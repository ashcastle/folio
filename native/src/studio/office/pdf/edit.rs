use super::*;
use render::box_of;

pub(super) fn rgb(c: Color) -> engine::Rgb {
    [c >> 16, c >> 8 & 255, c & 255].map(|v| f64::from(v) / 255.)
}

impl Pdf {
    pub(super) fn objects(&self) -> impl Iterator<Item = &engine::Added> {
        self.doc().added().iter().filter(|a| a.page == self.page)
    }
    pub(super) fn object(&self, index: usize) -> Option<&AddedContent> {
        self.objects().nth(index).map(|a| &a.content)
    }
    pub(super) fn comment(&self, index: usize) -> Option<&pdfcraft_render::Annotation> {
        self.doc()
            .info
            .annotations
            .iter()
            .find(|a| a.page == self.page && a.index == index)
    }
    pub(super) fn selection_rect(&self) -> Option<Rect> {
        match self.selected.as_ref()? {
            Selection::Comment(i) => Some(
                self.user_bounds(
                    self.comment(*i)?
                        .shown_rect(self.info().rotation)
                        .map(f64::from),
                ),
            ),
            Selection::Object(i) => Some(self.object_bounds(self.object(*i)?.rect())),
            Selection::Field(i, j) => {
                Some(self.user_bounds(self.doc().form.get(*i)?.widgets.get(*j)?.rect))
            }
            Selection::Picture(_, r, _) | Selection::Line(_, _, r) | Selection::Insert(r) => {
                Some(*r)
            }
            Selection::Text(_) => None,
        }
    }
    // Page-image indexes identify a particular drawing operation. Editing a
    // placement must not replace the image resource shared by other pages.
    pub(super) fn select_picture(&mut self, index: usize) {
        self.selected = self.doc().page_images(self.page).get(index).map(|img| {
            Selection::Picture(
                index,
                self.user_bounds(img.frame_rect().unwrap_or(img.rect)),
                img.is_form,
            )
        });
    }
    pub(super) fn image_edit(&mut self, change: engine::ImageEdit) -> Result<()> {
        let Some(Selection::Picture(index, _, grouped)) = self.selected else {
            bail!("이미지를 선택하세요.")
        };
        let ungroup = matches!(change, engine::ImageEdit::Ungroup);
        ensure!(
            grouped == ungroup,
            "그룹 안의 이미지는 먼저 그룹을 해제하세요."
        );
        self.apply(Edit::EditPageImage {
            page: self.page,
            index,
            change,
        })?;
        if !ungroup {
            self.select_picture(index);
        }
        Ok(())
    }
    pub(super) fn last_object(&mut self) {
        let n = self.objects().count();
        self.selected = n.checked_sub(1).map(Selection::Object);
    }
    pub(super) fn edit_object(&mut self, i: usize, focus: bool) {
        if let Some(AddedContent::Text(t)) = self.object(i) {
            let size = t.size;
            let [r, g, b] = t.color.map(|c| (c.clamp(0., 1.) * 255.).round() as u32);
            self.size = size;
            self.color = r << 16 | g << 8 | b;
            if focus {
                self.focus = Some("text".into());
            }
        }
        self.selected = Some(Selection::Object(i));
    }

    pub(super) fn positioned(&self, [x, y]: Point, w: f32, h: f32) -> Rect {
        let w = w.min(self.info().width);
        let h = h.min(self.info().height);
        let x = x.clamp(0., (self.info().width - w).max(0.));
        let y = y.clamp(0., (self.info().height - h).max(0.));
        [x, y, x + w, y + h]
    }
    pub(super) fn draft(&mut self, r: Rect) {
        self.tool = Tool::Text;
        self.selected = Some(Selection::Insert(r));
        self.focus = Some("text".into());
    }
    pub(super) fn default_text(&self) -> Rect {
        let [x, y] = self.viewport.page(self.center());
        let width = (self.info().width * 0.6).min(320.);
        self.positioned(
            [x - width / 2., y - self.size as f32 * 0.6],
            width,
            self.size as f32 * 1.3,
        )
    }
    fn text_edit(&self, mut edit: Edit) -> Result<Edit> {
        let t = match &mut edit {
            Edit::AddText { text, .. }
            | Edit::UpdateContent {
                content: AddedContent::Text(text),
                ..
            } => text,
            _ => return Ok(edit),
        };
        if t.font_resource.is_some() || engine::first_undrawable(t).is_none() {
            return Ok(edit);
        }
        ensure!(
            pdfcraft_fonts::embedding::covers(KOREAN_FACE, &t.text),
            "선택한 글꼴로 표시할 수 없는 문자가 있습니다."
        );
        let (resource, register) = self.korean_resource()?;
        t.font_resource = Some(resource);
        Ok(self.with_font(edit, register))
    }
    // PdfCraft gives a newly registered Unicode font the first free PCFullN
    // resource. Inspect the actual inherited page dictionary, including keys
    // of fonts too large or damaged to appear in the text editor's font list.
    // Both registration and placement must be the same undoable operation.
    fn korean_resource(&self) -> Result<(String, bool)> {
        let doc = self.doc();
        if let Some(font) = doc
            .text_editor_fonts(self.page)
            .into_iter()
            .find(|f| f.resource.starts_with("PCFull") && f.bytes == KOREAN_FACE)
        {
            return Ok((font.resource, false));
        }
        let source =
            pdfcraft_cos::Document::open_with_password(doc.bytes.clone(), doc.password.as_deref())?;
        let page =
            pdfcraft_model::page_at(&source, self.page).context("현재 쪽을 찾을 수 없습니다.")?;
        let resources = page
            .dict
            .get(b"Resources")
            .and_then(|o| source.dict(o))
            .unwrap_or_default();
        let fonts = resources
            .get(b"Font")
            .and_then(|o| source.dict(o))
            .unwrap_or_default();
        let name = (0..=65535)
            .map(|i| format!("PCFull{i}"))
            .find(|k| !fonts.contains(k.as_bytes()))
            .context("이 쪽에 등록된 글꼴이 너무 많습니다.")?;
        Ok((name, true))
    }
    fn with_font(&self, edit: Edit, register: bool) -> Edit {
        if !register {
            return edit;
        }
        Edit::Batch {
            label: "문서 텍스트".into(),
            edits: vec![
                Edit::RegisterTextFont {
                    page: self.page,
                    bytes: Arc::new(KOREAN_FACE.to_vec()),
                },
                edit,
            ],
        }
    }
    fn replace_line(&mut self, line: usize, text: &str) -> Result<()> {
        // Preserve the source font whenever it encodes the replacement. A
        // Latin-only font can instead be replaced on just the target span.
        let direct = self.apply(Edit::EditTextLine {
            page: self.page,
            line,
            text: text.into(),
        });
        if direct.is_ok()
            || !text.chars().any(fields::is_korean)
            || !pdfcraft_fonts::embedding::covers(KOREAN_FACE, text)
        {
            return direct;
        }
        let blocks = self.doc().text_blocks(self.page);
        let Some((index, block)) = blocks
            .iter()
            .enumerate()
            .find(|(_, b)| b.lines.contains(&line) && !b.invisible)
        else {
            return direct;
        };
        let mut spans = block.spans.iter().filter(|(_, i)| *i == line);
        let Some((span, _)) = spans.next() else {
            return direct;
        };
        if spans.next().is_some() || block.editor_text.get(span.clone()).is_none() {
            return direct;
        }
        let mut replacement = block.editor_text.clone();
        replacement.replace_range(span.clone(), text);
        let (resource, register) = self.korean_resource()?;
        let mut style = engine::BlockStyle::default();
        if block.lines.len() == 1 {
            style.resource = Some(resource)
        } else {
            style.ranges.push(engine::RangeStyle {
                range: span.start..span.start + text.len(),
                family: None,
                resource: Some(resource),
                size: None,
                color: None,
                underline: None,
                char_spacing: None,
                scale: None,
                rise: None,
            });
        }
        let edit = Edit::EditTextBlock {
            page: self.page,
            block: index,
            text: replacement,
            style,
        };
        self.apply(self.with_font(edit, register))
    }
    fn add_text(&mut self, r: Rect, text: &str) -> Result<()> {
        ensure!(!text.trim().is_empty(), "추가할 텍스트를 입력하세요.");
        let item = AddedText {
            rect: self.display_bounds(r),
            text: text.to_owned(),
            color: rgb(self.color),
            size: self.size,
            ..Default::default()
        };
        self.apply(self.text_edit(Edit::AddText {
            page: self.page,
            text: item,
        })?)?;
        self.last_object();
        self.tool = Tool::Edit;
        Ok(())
    }
    pub(super) fn update_object(&mut self, index: usize, content: AddedContent) -> Result<()> {
        self.apply(self.text_edit(Edit::UpdateContent {
            page: self.page,
            index,
            content,
        })?)?;
        self.selected = Some(Selection::Object(index));
        Ok(())
    }
    pub(super) fn set_text(&mut self, text: &str) -> Result<()> {
        ensure!(text.len() <= MAX_TEXT, "텍스트는 128KB 이내로 입력하세요.");
        match self.selected.clone() {
            Some(Selection::Insert(r)) => self.add_text(r, text),
            Some(Selection::Line(line, _, rect)) => {
                self.replace_line(line, text)?;
                // Re-read the inventory after reflow. One edit can rebuild a
                // text stream and change the indices of the following lines.
                if let Some((i, l)) = self
                    .doc()
                    .text_lines(self.page)
                    .into_iter()
                    .enumerate()
                    .find(|(_, l)| {
                        let b = self.user_bounds(l.rect);
                        l.text == text && (b[0] - rect[0]).abs() < 2. && (b[1] - rect[1]).abs() < 8.
                    })
                {
                    self.selected = Some(Selection::Line(i, l.text, self.user_bounds(l.rect)));
                }
                Ok(())
            }
            Some(Selection::Object(index)) => {
                let Some(AddedContent::Text(t)) = self.object(index) else {
                    bail!("텍스트 상자를 선택하세요.")
                };
                let mut t = t.clone();
                t.text = text.into();
                self.update_object(index, AddedContent::Text(t))
            }
            _ => bail!("편집할 텍스트를 선택하세요."),
        }
    }
    pub(super) fn change_style(&mut self, id: &str) -> Result<()> {
        match self.selected {
            Some(Selection::Object(i)) => {
                if let Some(AddedContent::Text(t)) = self.object(i) {
                    let mut t = t.clone();
                    match id {
                        "size" => t.size = self.size,
                        "color" => t.set_color(rgb(self.color)),
                        "bold" => t.bold = !t.bold,
                        "italic" => t.italic = !t.italic,
                        "left" => t.align = engine::TextAlign::Left,
                        "center" => t.align = engine::TextAlign::Center,
                        "right" => t.align = engine::TextAlign::Right,
                        _ => return Ok(()),
                    }
                    self.update_object(i, AddedContent::Text(t))?;
                }
            }
            Some(Selection::Comment(index)) if matches!(id, "color" | "weight") => {
                self.apply(Edit::StyleAnnotation {
                    page: self.page,
                    index,
                    color: (id == "color").then(|| rgb(self.color)),
                    opacity: None,
                    width: (id == "weight").then_some(self.weight),
                    endings: None,
                })?;
                self.selected = Some(Selection::Comment(index));
            }
            _ => {}
        }
        Ok(())
    }
    pub(super) fn shift_selection(&mut self, a: Point, b: Point) -> Result<()> {
        if a == b {
            return Ok(());
        }
        match self.selected.clone() {
            Some(Selection::Picture(_, _, false)) => {
                let delta = [f64::from(b[0] - a[0]), f64::from(b[1] - a[1])];
                let [dx, dy] = self
                    .doc()
                    .object_move_offset(self.page, delta)
                    .map_err(anyhow::Error::msg)?;
                self.image_edit(engine::ImageEdit::Transform([1., 0., 0., 1., dx, dy]))?;
            }
            Some(Selection::Object(i)) => {
                let original = self.object(i).context("개체를 선택하세요.")?;
                let [x, y, r, t] = self.object_bounds(original.rect());
                let moved = self.positioned([x + b[0] - a[0], y + b[1] - a[1]], r - x, t - y);
                self.update_object(i, original.with_rect(self.display_bounds(moved)))?;
            }
            Some(Selection::Comment(index)) => {
                let a = self.info().view_to_user(a[0], a[1]);
                let b = self.info().view_to_user(b[0], b[1]);
                self.apply(Edit::MoveAnnotation {
                    page: self.page,
                    index,
                    dx: f64::from(b[0] - a[0]),
                    dy: f64::from(b[1] - a[1]),
                })?;
                self.selected = Some(Selection::Comment(index));
            }
            _ => {}
        }
        Ok(())
    }
    pub(super) fn resize_selection(&mut self, axis: usize, dimension: f32) -> Result<()> {
        if let Some(Selection::Picture(_, r, false)) = self.selected {
            let mut scale = [1., 1.];
            let side = r[axis + 2] - r[axis];
            ensure!(side > 0., "이미지 크기를 확인하세요.");
            let user_axis = if matches!(self.info().rotation, 90 | 270) {
                1 - axis
            } else {
                axis
            };
            scale[user_axis] = f64::from(dimension / side);
            let [sx, sy] = scale;
            let [x, y] = self.info().view_to_user_f64(r[0].into(), r[1].into());
            return self.image_edit(engine::ImageEdit::Transform([
                sx,
                0.,
                0.,
                sy,
                x * (1. - sx),
                y * (1. - sy),
            ]));
        }
        let Some(Selection::Object(i)) = self.selected else {
            bail!("개체를 선택하세요.")
        };
        let original = self.object(i).context("개체를 선택하세요.")?;
        let mut r = self.object_bounds(original.rect());
        r[axis + 2] = r[axis] + dimension;
        self.update_object(i, original.with_rect(self.display_bounds(r)))
    }

    pub(super) fn add_comment(&mut self, shape: Shape) -> Result<()> {
        let subtype = shape.subtype();
        let note = matches!(shape, Shape::Note { .. });
        let markup = matches!(
            shape,
            Shape::TextMarkup {
                kind: Markup::Highlight,
                ..
            } | Shape::FreehandHighlight { .. }
        );
        let style = Style {
            width: self.weight,
            color: rgb(if note || markup {
                self.marker
            } else {
                self.color
            }),
            ..Style::default()
        };
        self.apply(Edit::AddAnnotation(NewAnnotation {
            page: self.page,
            shape,
            style,
            contents: String::new(),
            author: self.author.clone(),
        }))?;
        self.selected = self
            .doc()
            .info
            .annotations
            .iter()
            .filter(|a| a.page == self.page && a.subtype == subtype && !a.is_reply())
            .max_by_key(|a| a.index)
            .map(|a| Selection::Comment(a.index));
        if note {
            self.tool = Tool::Select;
            self.focus = Some("comment".into());
        }
        Ok(())
    }
    pub(super) fn set_comment(&mut self, text: &str, reply: bool) -> Result<()> {
        let Some(Selection::Comment(index)) = self.selected else {
            bail!("주석을 선택하세요.")
        };
        let page = self.page;
        let text = text.to_owned();
        self.apply(if reply {
            ensure!(!text.trim().is_empty(), "답글을 입력하세요.");
            Edit::ReplyToAnnotation {
                page,
                index,
                text,
                author: self.author.clone(),
            }
        } else {
            Edit::SetAnnotationContents { page, index, text }
        })?;
        self.selected = Some(Selection::Comment(index));
        Ok(())
    }
    pub(super) fn text_markup(&mut self, range: Range<usize>) -> Result<()> {
        let rects = self.page_text(self.page)?.line_rects(range);
        self.markup(rects)
    }
    fn markup(&mut self, rects: Vec<Rect>) -> Result<()> {
        ensure!(!rects.is_empty(), "텍스트를 선택하세요.");
        let kind = match self.tool {
            Tool::Underline => Markup::Underline,
            Tool::Strike => Markup::StrikeOut,
            _ => Markup::Highlight,
        };
        let quads = rects
            .into_iter()
            .map(|r| self.info().view_rect_to_quad(r))
            .collect();
        self.add_comment(Shape::TextMarkup { kind, quads })
    }
    pub(super) fn complete_shape(&mut self, points: Vec<Point>) -> Result<()> {
        let Some((&a, &b)) = points.first().zip(points.last()) else {
            return Ok(());
        };
        let click = (a[0] - b[0]).abs().max((a[1] - b[1]).abs()) < 3. / self.viewport.zoom;
        let rect = if click {
            let (w, h) = match self.tool {
                Tool::Check => (18., 18.),
                Tool::Field => (160., 22.),
                Tool::Text => (240., self.size as f32 * 1.25),
                _ => (115., 54.),
            };
            self.positioned(a, w, h)
        } else {
            box_of(a, b)
        };
        if self.tool == Tool::Text {
            self.draft(rect);
            return Ok(());
        }
        if matches!(self.tool, Tool::Highlight | Tool::Underline | Tool::Strike) {
            return if click {
                Ok(())
            } else {
                self.markup(vec![rect])
            };
        }
        let rect = self.info().view_rect_to_user(rect).map(f64::from);
        if self.tool == Tool::Stamp {
            match self.stamp {
                Stamp::Stock(stamp) => self.add_comment(Shape::Stamp {
                    rect,
                    stamp,
                    by: None,
                })?,
                Stamp::Custom(i) => {
                    let file = self.stamps.get(i).context("인감을 선택하세요.")?.clone();
                    self.apply(Edit::AddCustomStamp {
                        page: self.page,
                        rect,
                        name: file.name.clone(),
                        file,
                        author: self.author.clone(),
                        line: None,
                    })?;
                    self.selected = self
                        .doc()
                        .info
                        .annotations
                        .iter()
                        .filter(|a| a.page == self.page && a.subtype == "Stamp")
                        .max_by_key(|a| a.index)
                        .map(|a| Selection::Comment(a.index));
                }
            }
            self.tool = Tool::Select;
            return Ok(());
        }
        if matches!(self.tool, Tool::Field | Tool::Check) {
            let kind = if self.tool == Tool::Check {
                NewField::CheckBox
            } else {
                NewField::Text {
                    multiline: rect[3] - rect[1] > 34.,
                }
            };
            self.apply(Edit::AddField {
                page: self.page,
                rect,
                kind,
                name: None,
            })?;
            self.tool = Tool::Select;
            if let Some(i) = self.doc().form.len().checked_sub(1) {
                self.select_field(i, 0, false)?;
            }
            return Ok(());
        }
        let to_user = |p: Point| self.info().view_to_user(p[0], p[1]).map(f64::from);
        let shape = match self.tool {
            Tool::Note => Shape::Note {
                at: to_user(a),
                icon: engine::NoteIcon::Note,
            },
            Tool::Rectangle => Shape::Rectangle { rect },
            Tool::Oval => Shape::Oval { rect },
            Tool::Arrow if !click => Shape::Line {
                from: to_user(a),
                to: to_user(b),
                start: engine::LineEnding::None,
                end: engine::LineEnding::ClosedArrow,
            },
            Tool::Ink if points.len() >= 2 => Shape::Ink {
                strokes: vec![points.into_iter().map(to_user).collect()],
            },
            _ => return Ok(()),
        };
        self.add_comment(shape)
    }
    pub(super) fn writable(&self, f: &engine::FormField, w: &engine::FormWidget) -> bool {
        !w.read_only
            && !w.hidden
            && !w.locked
            && !f.read_only()
            && !f.has(field_flags::PASSWORD | field_flags::FILE_SELECT)
            && self.doc().allows_form_filling()
    }
    pub(super) fn select_field(&mut self, i: usize, j: usize, activate: bool) -> Result<()> {
        let Some(field) = self.doc().form.get(i) else {
            bail!("양식 필드를 찾을 수 없습니다.")
        };
        let widget = field
            .widgets
            .get(j)
            .context("양식 위치를 찾을 수 없습니다.")?;
        ensure!(
            widget.page == Some(self.page) && !widget.hidden,
            "현재 쪽에 없는 양식입니다."
        );
        let rect = self.user_bounds(widget.rect);
        let can = self.writable(field, widget);
        let kind = field.kind;
        self.selected = Some(Selection::Field(i, j));
        self.show_area(rect);
        if !can {
            return Ok(());
        }
        match kind {
            FormFieldKind::Text => self.focus = Some("field-value".into()),
            FormFieldKind::CheckBox | FormFieldKind::Radio if activate => self.toggle_field()?,
            _ => {}
        }
        Ok(())
    }
    pub(super) fn toggle_field(&mut self) -> Result<()> {
        let Some(Selection::Field(i, j)) = self.selected else {
            bail!("체크 항목을 선택하세요.")
        };
        let field = &self.doc().form[i];
        let next = match field.kind {
            FormFieldKind::CheckBox if field.widget_on(j) => FieldValue::Check(false),
            FormFieldKind::CheckBox | FormFieldKind::Radio => FieldValue::Widget(j),
            _ => bail!("체크 항목을 선택하세요."),
        };
        self.value_field(next)
    }
    pub(super) fn choose(&mut self, index: usize) -> Result<()> {
        let Some(Selection::Field(i, _)) = self.selected else {
            bail!("양식 필드를 선택하세요.")
        };
        let field = &self.doc().form[i];
        ensure!(index < field.options.len(), "선택 항목을 확인하세요.");
        let mut selected = if field.has(field_flags::MULTI_SELECT) {
            field.picked_in_order()
        } else {
            vec![]
        };
        if selected.contains(&index) {
            selected.retain(|&n| n != index)
        } else {
            selected.push(index)
        }
        self.value_field(FieldValue::ChoiceIndices(selected))
    }
    pub(super) fn value_field(&mut self, value: FieldValue) -> Result<()> {
        let Some(Selection::Field(i, j)) = self.selected else {
            bail!("양식 필드를 선택하세요.")
        };
        let field = &self.doc().form[i];
        ensure!(
            self.writable(field, &field.widgets[j]),
            "이 양식 항목은 변경할 수 없습니다."
        );
        let name = field.name.clone();
        self.apply(Edit::SetFieldValue {
            name: name.clone(),
            value,
        })?;
        self.selected = self
            .doc()
            .form
            .iter()
            .position(|f| {
                f.name == name && f.widgets.get(j).is_some_and(|w| w.page == Some(self.page))
            })
            .map(|i| Selection::Field(i, j));
        Ok(())
    }
    pub(super) fn delete_selection(&mut self) -> Result<()> {
        let page = self.page;
        let edit = match self.selected.clone() {
            Some(Selection::Picture(index, _, false)) => Edit::EditPageImage {
                page,
                index,
                change: engine::ImageEdit::Delete,
            },
            Some(Selection::Object(index)) => Edit::DeleteContent { page, index },
            Some(Selection::Comment(index)) => Edit::DeleteAnnotation { page, index },
            Some(Selection::Field(i, widget)) => Edit::DeleteWidget {
                name: self.doc().form[i].name.clone(),
                widget,
            },
            Some(Selection::Line(line, _, _)) => Edit::EditTextLine {
                page,
                line,
                text: String::new(),
            },
            _ => {
                self.selected = None;
                return Ok(());
            }
        };
        self.apply(edit)
    }
    pub(super) fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        self.doc().check_copying()?;
        let Some(selection) = self.selected.clone() else {
            return Ok(None);
        };
        let text = match selection {
            Selection::Text(range) => {
                ensure!(!cut, "원문을 자르려면 문장 편집으로 줄을 선택하세요.");
                self.page_text(self.page)?.text_of(range)
            }
            Selection::Object(i) => match self.object(i) {
                Some(AddedContent::Text(t)) => t.text.clone(),
                _ => return Ok(None),
            },
            Selection::Line(_, t, _) => t,
            Selection::Comment(index) => self
                .comment(index)
                .and_then(|a| a.contents.clone())
                .unwrap_or_default(),
            _ => return Ok(None),
        };
        if text.is_empty() {
            return Ok(None);
        }
        if cut {
            self.delete_selection()?;
        }
        Ok(Some(text))
    }
    pub(super) fn paste(&mut self, text: &str) -> Result<()> {
        ensure!(text.len() <= MAX_TEXT, "붙여넣을 텍스트가 너무 큽니다.");
        let r = if let Some(Selection::Insert(r)) = self.selected {
            r
        } else {
            self.default_text()
        };
        self.add_text(r, text)
    }
}
