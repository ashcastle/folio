use super::*;
use Control as C;

pub(super) const EFFECTS: &[(&str, &str)] = &[
    ("fade", "서서히 나타내기"),
    ("appear", "나타내기"),
    ("fly", "날아오기"),
    ("zoom", "확대"),
    ("wipe", "닦아내기"),
    ("spin", "회전"),
    ("pulse", "맥박"),
];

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
        if let Some(show) = self.playback.as_ref().filter(|_| showing) {
            let rehearsal = show.rehearsal.is_some();
            let mut toolbar = vec![
                C::button("prev", "이전"),
                C::button("next", "다음"),
                C::Separator,
            ];
            if rehearsal {
                toolbar.extend([
                    C::button("stop", "시간 적용"),
                    C::button("show.cancel", "연습 취소"),
                ]);
            } else {
                toolbar.push(C::button("stop", "발표 종료"));
            }
            let mut side = vec![];
            if show.presenter {
                side.push(C::section(if rehearsal {
                    "예행 연습"
                } else {
                    "발표자 보기"
                }));
                side.push(C::note(format!(
                    "현재 {:.1}초 · 전체 {:.1}초",
                    show.clock.elapsed().as_secs_f64(),
                    show.started.elapsed().as_secs_f64()
                )));
                side.push(C::note(show.following().map_or_else(
                    || "마지막 슬라이드".to_owned(),
                    |pos| format!("다음 슬라이드 {}", show.order[pos] + 1),
                )));
            }
            side.extend([
                C::section("발표자 노트"),
                C::note(
                    st.current_slide()
                        .map(|s| s.notes_text())
                        .unwrap_or_default(),
                ),
                C::note(if rehearsal {
                    "마지막 장에서 다음 또는 Esc로 연습 시간을 적용합니다."
                } else {
                    "좌우 방향키로 이동하고 Esc로 편집을 계속하세요."
                }),
            ]);
            return View {
                scene,
                status,
                toolbar,
                side,
                repaint_ms: if show.playing {
                    Some(16)
                } else if show.presenter || show.advance.is_some() {
                    Some(100)
                } else {
                    None
                },
            };
        }
        let kind = &self.session.tool.kind;
        let mut toolbar = vec![];
        if !master {
            toolbar.extend([
                C::button("visible.prev", "이전"),
                C::button("visible.next", "다음"),
                C::Separator,
                C::button("show.start", "처음부터"),
                C::button("show", "현재부터"),
                C::button("show.presenter", "발표자 보기"),
                C::button("show.rehearse", "예행 연습"),
                C::choice("show.timings", "시간 사용", st.doc.show.use_timings),
                C::Separator,
                C::button("slide.new", "새 슬라이드"),
                C::button("blank", "빈 장"),
                C::button("slide.duplicate", "장 복제"),
                C::choice(
                    "slide.hide",
                    "숨김",
                    st.current_slide().is_some_and(|s| s.hidden),
                ),
                C::button("slide.delete", "장 삭제"),
                C::panel("find", "찾기", self.search.open),
                C::Separator,
            ]);
        }
        let selected = st.selected_shapes();
        if let Some(shape) = selected.first() {
            if shape.text.is_some() || sel.text.is_some() {
                toolbar.extend([
                    C::button("format.bold", "굵게"),
                    C::button("format.italic", "기울임"),
                    C::button("format.underline", "밑줄"),
                    C::button("format.strikethrough", "취소선"),
                    C::Separator,
                    C::button("format.alignLeft", "왼쪽"),
                    C::button("format.alignCenter", "가운데"),
                    C::button("format.alignRight", "오른쪽"),
                    C::button("format.bullets", "글머리"),
                    C::button("format.numbering", "번호"),
                    C::Separator,
                ]);
            }
            toolbar.extend([
                C::button("arrange.bringToFront", "맨 앞으로"),
                C::button("arrange.sendToBack", "맨 뒤로"),
                C::button("arrange.rotateRight", "우회전"),
                C::button("edit.duplicate", "개체 복제"),
            ]);
            if sel.shapes.len() > 1 {
                toolbar.push(C::button("arrange.group", "그룹"));
            }
            if matches!(&shape.kind, deckcraft_model::ShapeKind::Group { .. }) {
                toolbar.push(C::button("arrange.ungroup", "그룹 해제"));
            }
            toolbar.push(C::Separator);
        }
        toolbar.extend([
            C::choice("tool.select", "선택", kind == &ToolKind::Select),
            C::choice("tool.text", "텍스트", kind == &ToolKind::TextBox),
        ]);
        for (id, label, preset) in [
            ("tool.rect", "사각형", "rect"),
            ("tool.ellipse", "타원", "ellipse"),
            ("tool.arrow", "화살표", "rightArrow"),
            ("tool.star", "별", "star5"),
            ("tool.line", "선", "line"),
        ] {
            toolbar.push(C::choice(
                id,
                label,
                matches!(kind,ToolKind::Shape{preset:p} if p==preset),
            ));
        }
        toolbar.push(C::files("picture", "그림…", false));
        if master {
            toolbar.push(C::button("master", "마스터 닫기"));
        } else {
            toolbar.extend([
                C::button("table", "표"),
                C::button("chart", "차트"),
                C::Separator,
                C::button("master", "마스터"),
            ]);
        }
        toolbar.extend([
            C::button("zoom.out", "축소"),
            C::button("fit", "맞춤"),
            C::button("zoom.in", "확대"),
        ]);
        let mut side = vec![];
        if let Some(msg) = &self.warning {
            side.push(C::note(msg));
        }
        if !master && self.search.open {
            self.search.controls(&mut side);
        }
        if let Some(shape) = st.selected_shapes().first() {
            if sel.shapes.len() == 1 {
                self.object_controls(st, shape, &mut toolbar, &mut side);
            }
            let transform = cmd::xfrm_of(&st.doc, sel, shape);
            if shape.text.is_some() || sel.text.is_some() {
                side.extend([
                    C::section("글자"),
                    C::button("format.bold", "굵게"),
                    C::button("format.italic", "기울임"),
                    C::button("format.underline", "밑줄"),
                    C::button("format.strikethrough", "취소선"),
                    C::button("format.superscript", "위 첨자"),
                    C::button("format.subscript", "아래 첨자"),
                    C::field("size", "크기 (pt)", ""),
                    C::field("font", "글꼴", ""),
                    C::field("color", "글자색", ""),
                    C::field("highlight", "강조색", ""),
                    C::button("format.highlight", "강조색 지우기"),
                    C::button("format.clear", "서식 지우기"),
                    C::section("단락"),
                    C::field("format.lineSpacing", "줄 간격 (배수)", ""),
                    C::button("format.alignLeft", "왼쪽 정렬"),
                    C::button("format.alignCenter", "가운데 정렬"),
                    C::button("format.alignRight", "오른쪽 정렬"),
                    C::button("format.justify", "양쪽 맞춤"),
                    C::button("anchor:top", "위쪽 맞춤"),
                    C::button("anchor:middle", "세로 가운데"),
                    C::button("anchor:bottom", "아래쪽 맞춤"),
                    C::button("format.indent", "들여쓰기"),
                    C::button("format.outdent", "내어쓰기"),
                    C::button("format.bullets", "글머리 기호"),
                    C::button("format.numbering", "번호 매기기"),
                ]);
            }
            if let deckcraft_model::ShapeKind::Picture { fill } = &shape.kind {
                let percent = |v: f64| format!("{:.2}", v * 100.);
                side.extend([
                    C::section("그림"),
                    C::files("picture.change", "그림 바꾸기…", false),
                    C::field("brightness", "밝기 (%)", percent(fill.adjust.brightness)),
                    C::field("contrast", "대비 (%)", percent(fill.adjust.contrast)),
                    C::field(
                        "transparency",
                        "투명도 (%)",
                        percent(1. - fill.alpha.unwrap_or(1.)),
                    ),
                    C::choice("picture.gray", "회색조", fill.adjust.grayscale),
                    C::note("자르기 (%) · 왼쪽 위 오른쪽 아래"),
                    C::field("picture.crop", "자르기", fill.crop.map(percent).join(" ")),
                    C::button("picture.reset", "그림 원래대로"),
                ]);
                if !master {
                    side.push(C::button("picture.compress", "선택 그림 압축 · 150 ppi"));
                }
            }
            side.extend([
                C::section("개체"),
                C::field("name", "이름", &shape.name),
                C::field("fill", "채우기", ""),
                C::button("shape.noFill", "채우기 없음"),
                C::field("line", "윤곽선 색", ""),
                C::field("lineWidth", "선 굵기 (pt)", ""),
                C::button("shape.noLine", "윤곽선 없음"),
                C::field("x", "가로 위치", format!("{:.1}", transform.x)),
                C::field("y", "세로 위치", format!("{:.1}", transform.y)),
                C::field("w", "너비", format!("{:.1}", transform.w)),
                C::field("h", "높이", format!("{:.1}", transform.h)),
                C::field("shape.aspectWidth", "비율 유지 너비 (pt)", ""),
            ]);
            let mut framed = false;
            for &s in &selected {
                use deckcraft_model::ShapeKind::*;
                deckcraft_model::walk(std::slice::from_ref(s), &mut |x, _| {
                    framed |= matches!(x.kind, Table(_) | Chart(_))
                });
            }
            if !framed {
                side.push(C::field(
                    "shape.angle",
                    "회전 각도 (°)",
                    format!("{:.1}", transform.rot),
                ));
            }
            side.extend([
                C::field("shape.altText", "대체 텍스트", &shape.descr),
                C::section(if sel.shapes.len() > 1 {
                    "선택 개체 정렬"
                } else {
                    "슬라이드에 정렬"
                }),
                C::button("align:left", "왼쪽"),
                C::button("align:center", "가로 가운데"),
                C::button("align:right", "오른쪽"),
                C::button("align:top", "위쪽"),
                C::button("align:middle", "세로 가운데"),
                C::button("align:bottom", "아래쪽"),
            ]);
            if sel.shapes.len() > 1 {
                side.extend([
                    C::button("distribute:horizontal", "가로 간격 동일하게"),
                    C::button("distribute:vertical", "세로 간격 동일하게"),
                ]);
            }
            side.extend([
                C::section("배치"),
                C::button("arrange.rotateLeft", "왼쪽 90° 회전"),
                C::button("arrange.rotateRight", "오른쪽 90° 회전"),
                C::button("arrange.flipHorizontal", "좌우 반전"),
                C::button("arrange.flipVertical", "상하 반전"),
                C::button("arrange.bringForward", "한 단계 앞으로"),
                C::button("arrange.sendBackward", "한 단계 뒤로"),
                C::button("arrange.bringToFront", "맨 앞으로"),
                C::button("arrange.sendToBack", "맨 뒤로"),
                C::button("arrange.group", "그룹으로 묶기"),
                C::button("arrange.ungroup", "그룹 해제"),
                C::button("edit.duplicate", "개체 복제"),
                C::button("edit.delete", "개체 삭제"),
            ]);
            if !master && let Some(slide) = st.current_slide() {
                let count = slide
                    .animations
                    .iter()
                    .filter(|a| sel.shapes.contains(&a.shape))
                    .count();
                side.push(C::section(format!("애니메이션 · 선택한 개체에 {count}개")));
                for &(effect, label) in EFFECTS {
                    side.push(C::button(format!("animation:{effect}"), label));
                }
                if count > 0 {
                    side.push(C::button("animation.clear", "선택한 개체의 효과 지우기"));
                }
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
            let show = &st.doc.show;
            side.extend([
                C::section("슬라이드 쇼 설정"),
                C::choice(
                    "show.all",
                    "전체 슬라이드",
                    show.range.is_none() && show.custom_show.is_none(),
                ),
                C::field(
                    "show.range",
                    "발표 범위 (시작-끝)",
                    show.range
                        .map(|(a, b)| format!("{a}-{b}"))
                        .unwrap_or_default(),
                ),
            ]);
            if show.show_type != "kiosk" {
                side.push(C::choice("show.loop", "Esc까지 반복", show.loop_until_esc));
            }
            for (i, custom) in st.doc.custom_shows.iter().enumerate() {
                side.push(C::choice(
                    format!("show.custom:{i}"),
                    format!("사용자 지정 · {}", custom.name),
                    show.custom_show.as_ref() == Some(&custom.name),
                ));
            }
            if show.custom_show.is_some() {
                side.push(C::button("show.load", "선택한 목록 불러오기"));
            }
            side.extend([
                C::field("show.name", "발표 목록 이름", &self.show_name),
                C::field("show.order", "순서 (1, 3, 2, 1)", &self.show_order),
                C::note("순서를 비우면 현재 발표 순서를 복사합니다."),
                C::button("show.add", "새 발표 목록 만들기"),
            ]);
            if st
                .doc
                .custom_shows
                .iter()
                .any(|c| c.name == self.show_name.trim())
            {
                side.push(C::button("show.update", "목록 순서 바꾸기"));
                if show.custom_show.as_deref() != Some(self.show_name.trim()) {
                    side.push(C::button("show.delete", "입력한 목록 삭제"));
                }
            }
            side.extend([
                C::section("슬라이드"),
                C::field("page", "이동", number),
                C::button("slide.first", "첫 슬라이드"),
                C::button("slide.last", "마지막 슬라이드"),
                C::button("prev", "이전 슬라이드"),
                C::button("next", "다음 슬라이드"),
                C::button("blank", "빈 슬라이드 추가"),
                C::field("slide.move", "순서 변경", number),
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
                C::files("slide.notes", "노트를 텍스트 파일로 교체…", false),
                C::files("deck.outline", "Markdown 개요로 슬라이드 추가…", false),
                C::section("삽입"),
                C::button("table", "표 3 × 3"),
                C::button("chart", "세로 막대 차트"),
                C::button("tool.star", "별 그리기"),
                C::button("shape:roundRect", "둥근 사각형"),
                C::button("shape:triangle", "삼각형"),
                C::button("shape:diamond", "마름모"),
                C::button("shape:hexagon", "육각형"),
                C::button("shape:cloud", "구름"),
                C::section("레이아웃"),
                C::button("layout:title", "제목"),
                C::button("layout:titleAndContent", "제목과 내용"),
                C::button("layout:twoContent", "두 개의 내용"),
                C::button("layout:sectionHeader", "구역 머리글"),
                C::button("layout:comparison", "비교"),
                C::button("layout:titleOnly", "제목만"),
                C::button("layout:blank", "빈 화면"),
                C::button("slide.reset", "레이아웃 재설정"),
                C::section("디자인"),
                C::button("design.slideSize:widescreen", "와이드 16∶9"),
                C::button("design.slideSize:standard", "표준 4∶3"),
                C::choice(
                    "portrait",
                    "세로 슬라이드",
                    st.doc.slide_size.height > st.doc.slide_size.width,
                ),
                C::choice(
                    "landscape",
                    "가로 슬라이드",
                    st.doc.slide_size.width > st.doc.slide_size.height,
                ),
                C::button("master", "마스터 편집"),
                C::files("theme", "테마 가져오기…", false),
                C::field("background", "배경색", ""),
                C::field("design.headerFooter", "번호와 바닥글 (제목 제외)", ""),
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
                ("split", "나누기"),
                ("reveal", "나타내기"),
                ("cover", "덮기"),
                ("morph", "모핑"),
            ] {
                side.push(C::choice(format!("transition:{id}"), label, current == id));
            }
            if let Some(t) = st
                .current_slide()
                .and_then(|s| s.transition.as_ref())
                .filter(|t| t.kind != "none")
            {
                side.push(C::field(
                    "transition.timing",
                    "전환 시간 (ms)",
                    t.duration_ms,
                ));
            }
            side.push(C::field(
                "transition.after",
                "자동 넘김 (ms · 비우면 해제)",
                st.current_slide()
                    .and_then(|s| s.transition.as_ref()?.advance_after_ms)
                    .map(|ms| ms.to_string())
                    .unwrap_or_default(),
            ));
            side.push(C::button("transition.applyAll", "전체에 적용"));
        }
        side.extend([
            C::section("내보내기"),
            C::export("pdf", "PDF", "pdf"),
            C::export("png", "현재 슬라이드 PNG", "png"),
            C::export("gif", "애니메이션 GIF", "gif"),
            C::export("potx", "PowerPoint 서식 파일", "potx"),
            C::export("ppsx", "PowerPoint 슬라이드 쇼 (PPSX)", "ppsx"),
            C::export("rtf", "슬라이드 개요 RTF", "rtf"),
            C::export("txt", "슬라이드 개요 TXT", "txt"),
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
