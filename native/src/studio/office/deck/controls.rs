use super::*;
use Control as C;

impl Deck {
    pub(super) fn controls(&self, scene: Scene, showing: bool, st: &DocState) -> View {
        let sel = &st.selection;
        let master = sel.target != Target::Slides;
        let count = st.doc.slides.len();
        let number = (sel.slide + 1).min(count);
        let status = format!(
            "슬라이드  {number} / {count}    ·    {}개 선택    ·    {}",
            sel.shapes.len(),
            self.project.to_uppercase()
        );
        if showing {
            return View {
                scene,
                status,
                toolbar: vec![
                    C::button("prev", "이전"),
                    C::button("next", "다음"),
                    C::button("stop", "발표 종료"),
                ],
                side: vec![
                    C::section("발표자 노트"),
                    C::note(
                        st.current_slide()
                            .map(|s| s.notes_text())
                            .unwrap_or_default(),
                    ),
                    C::note("좌우 방향키로 이동하고 Esc로 편집을 계속하세요."),
                ],
                repaint_ms: self.playback.as_ref().filter(|p| p.playing).map(|_| 16),
            };
        }
        let kind = &self.session.tool.kind;
        let mut toolbar = vec![
            C::choice("tool.select", "선택", kind == &ToolKind::Select),
            C::choice("tool.text", "텍스트", kind == &ToolKind::TextBox),
        ];
        for (id, label, preset) in [
            ("tool.rect", "사각형", "rect"),
            ("tool.ellipse", "타원", "ellipse"),
            ("tool.arrow", "화살표", "rightArrow"),
            ("tool.line", "선", "line"),
        ] {
            toolbar.push(C::choice(
                id,
                label,
                matches!(kind,ToolKind::Shape{preset:p} if p==preset),
            ));
        }
        toolbar.extend([C::files("picture", "그림…", false), C::Separator]);
        if master {
            toolbar.push(C::button("master", "마스터 닫기"));
        } else {
            toolbar.extend([
                C::button("slide.new", "새 슬라이드"),
                C::button("slide.duplicate", "복제"),
                C::button("show", "발표"),
            ]);
        }
        toolbar.push(C::button("fit", "맞춤"));
        let mut side = vec![];
        if let Some(msg) = &self.warning {
            side.push(C::note(msg));
        }
        if let Some(shape) = st.selected_shapes().first() {
            let transform = cmd::xfrm_of(&st.doc, sel, shape);
            if shape.text.is_some() || sel.text.is_some() {
                side.extend([
                    C::section("글자"),
                    C::button("format.bold", "굵게"),
                    C::button("format.italic", "기울임"),
                    C::button("format.underline", "밑줄"),
                    C::field("size", "크기 (pt)", ""),
                    C::field("font", "글꼴", ""),
                    C::field("color", "글자색", ""),
                    C::button("format.alignLeft", "왼쪽 정렬"),
                    C::button("format.alignCenter", "가운데 정렬"),
                    C::button("format.alignRight", "오른쪽 정렬"),
                    C::button("format.bullets", "글머리 기호"),
                    C::button("format.numbering", "번호 매기기"),
                ]);
            }
            side.extend([
                C::section("개체"),
                C::field("name", "이름", &shape.name),
                C::field("fill", "채우기", ""),
                C::field("x", "가로 위치", format!("{:.1}", transform.x)),
                C::field("y", "세로 위치", format!("{:.1}", transform.y)),
                C::field("w", "너비", format!("{:.1}", transform.w)),
                C::field("h", "높이", format!("{:.1}", transform.h)),
                C::button("arrange.bringToFront", "맨 앞으로"),
                C::button("arrange.sendToBack", "맨 뒤로"),
                C::button("arrange.group", "그룹으로 묶기"),
                C::button("arrange.ungroup", "그룹 해제"),
                C::button("edit.duplicate", "개체 복제"),
                C::button("edit.delete", "개체 삭제"),
            ]);
            if !master {
                side.extend([
                    C::section("애니메이션"),
                    C::button("animation:fade", "서서히 나타내기"),
                    C::button("animation:fly", "날아오기"),
                    C::button("animation:zoom", "확대"),
                    C::button("animation.clear", "효과 지우기"),
                ]);
            }
        }
        if master {
            side.extend([
                C::section("슬라이드 마스터"),
                C::button("master.insertLayout", "레이아웃 추가"),
                C::button("master.deleteLayout", "레이아웃 삭제"),
            ]);
            if let Some(m) = st.doc.masters.first() {
                for i in 0..m.layouts.len().min(200) {
                    side.push(C::choice(
                        format!("master:{i}"),
                        format!("레이아웃 {}", i + 1),
                        matches!(sel.target,Target::Layout{layout,..} if layout==i),
                    ));
                }
            }
        } else {
            side.extend([
                C::section("슬라이드"),
                C::field("page", "이동", number),
                C::button("prev", "이전 슬라이드"),
                C::button("next", "다음 슬라이드"),
                C::button("blank", "빈 슬라이드 추가"),
                C::button("up", "위로 이동"),
                C::button("down", "아래로 이동"),
                C::choice(
                    "slide.hide",
                    "발표에서 숨기기",
                    st.current_slide().is_some_and(|s| s.hidden),
                ),
                C::button("slide.delete", "슬라이드 삭제"),
                C::field(
                    "notes",
                    "발표자 노트",
                    st.current_slide()
                        .map(|s| s.notes_text())
                        .unwrap_or_default(),
                ),
                C::section("삽입"),
                C::button("table", "표 3 × 3"),
                C::button("chart", "세로 막대 차트"),
                C::button("tool.star", "별 그리기"),
                C::section("레이아웃"),
                C::button("layout:title", "제목"),
                C::button("layout:titleAndContent", "제목과 내용"),
                C::button("layout:twoContent", "두 개의 내용"),
                C::button("layout:blank", "빈 화면"),
                C::button("slide.reset", "레이아웃 재설정"),
                C::section("디자인"),
                C::button("master", "마스터 편집"),
                C::files("theme", "테마 가져오기…", false),
                C::field("background", "배경색", ""),
                C::section("화면 전환"),
            ]);
            let current = st
                .current_slide()
                .and_then(|s| s.transition.as_ref())
                .map_or("none", |t| t.kind.as_str());
            for (id, label) in [
                ("none", "없음"),
                ("fade", "페이드"),
                ("push", "밀어내기"),
                ("wipe", "닦아내기"),
                ("morph", "모핑"),
            ] {
                side.push(C::choice(format!("transition:{id}"), label, current == id));
            }
            side.push(C::button("transition.applyAll", "전체에 적용"));
        }
        side.extend([
            C::section("내보내기"),
            C::export("pdf", "PDF", "pdf"),
            C::export("png", "현재 슬라이드 PNG", "png"),
            C::export("gif", "애니메이션 GIF", "gif"),
            C::export("potx", "PowerPoint 서식 파일", "potx"),
            C::export("pptx", "PowerPoint 문서", "pptx"),
            C::export("deckcraft", "DeckCraft 프로젝트", "deckcraft"),
        ]);
        View {
            toolbar,
            side,
            scene,
            status,
            ..View::default()
        }
    }
}
