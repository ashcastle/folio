use super::Control as C;
use super::*;

fn field(id: &str, label: &str, n: impl Into<f64>) -> C {
    let s = format!("{:.5}", n.into());
    C::field(id, label, s.trim_end_matches('0').trim_end_matches('.'))
}
fn color(id: &str, label: &str, c: Color) -> C {
    C::field(id, label, format!("#{c:06X}"))
}
pub(super) fn short(text: &str, count: usize) -> String {
    if count == 0 {
        return String::new();
    }
    if text.chars().count() <= count {
        text.into()
    } else {
        let mut result: String = text.chars().take(count.saturating_sub(1)).collect();
        result.push('…');
        result
    }
}
pub(super) fn stamp(time: f64) -> String {
    let n = (time * 1000.).round() as u64;
    format!(
        "{:02}:{:02}:{:02}.{:03}",
        n / 3_600_000,
        n / 60_000 % 60,
        n / 1000 % 60,
        n % 1000
    )
}

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Panel {
    #[default]
    Clip,
    Timeline,
    Stage,
    Mixer,
    Library,
    Output,
}
const PANELS: &[(Panel, &str, &str)] = &[
    (Panel::Clip, "clip-panel", "클립"),
    (Panel::Timeline, "timeline-panel", "타임라인"),
    (Panel::Stage, "stage-panel", "장면"),
    (Panel::Mixer, "mixer-panel", "믹서"),
    (Panel::Library, "library-panel", "보관함"),
    (Panel::Output, "output", "내보내기"),
];

impl Panel {
    pub(super) fn by_id(id: &str) -> Option<Self> {
        PANELS.iter().find(|(_, k, _)| id == *k).map(|v| v.0)
    }
}

impl Media {
    pub(super) fn toolbar(&self) -> Vec<C> {
        if self.recorder.is_some() {
            return vec![C::choice("record", "녹음 끝내기 · Space", true)];
        }
        let playing = self.player.is_some();
        let film = self.doc().tool == Tool::Film;
        let mut bar = vec![C::files("import", "미디어 추가", true)];
        if self.sound() {
            bar.push(C::button("record", "마이크 녹음"));
        }
        if self.sound() || film {
            bar.push(C::button("track-add", "트랙 추가"));
        }
        for &(panel, id, label) in PANELS {
            if self.sound() && panel == Panel::Stage {
                continue;
            }
            bar.push(C::panel(id, label, self.panel == panel));
        }
        bar.extend([C::Separator, C::button("home", "처음")]);
        if self.sound() {
            bar.push(C::button("rewind", "5초 뒤로"));
        } else if film {
            bar.push(C::button("prev-edit", "이전 편집점"));
        }
        bar.extend([
            C::button("prev", "이전"),
            C::choice("play", if playing { "일시 정지" } else { "재생" }, playing),
            C::button("next", "다음"),
        ]);
        if self.sound() {
            bar.push(C::button("forward", "5초 앞으로"));
        } else if film {
            bar.push(C::button("next-edit", "다음 편집점"));
        }
        bar.extend([
            C::button("end", "끝"),
            C::choice("loop", "반복", self.looping),
            C::Separator,
            C::button("split", "분할"),
        ]);
        if film {
            bar.push(C::choice("snap", "편집점 맞춤", self.snapping));
            if !self.doc().clips.is_empty() {
                bar.extend([
                    C::button("split-all", "전체 분할"),
                    C::button("range-in", "구간 시작"),
                    C::button("range-out", "구간 끝"),
                ]);
                if self.range.is_some() && self.session.clip().is_some() {
                    bar.push(C::button("trim", "구간 유지"));
                }
                if self.session.selected.is_none() && self.session.lane.is_some() {
                    bar.push(C::button("close-gap", "빈틈 닫기"));
                }
            }
        }
        bar.extend([
            C::button("marker", "마커"),
            C::button("duplicate", "복제"),
            C::button("delete", "삭제"),
        ]);
        if self.sound() {
            bar.extend([
                C::button(
                    "silence",
                    if self.range.is_some() {
                        "구간 무음"
                    } else {
                        "무음 삽입"
                    },
                ),
                C::button("trim", "구간 유지"),
                C::button("cut-range", "구간 삭제"),
            ]);
        } else {
            if self.doc().tool == Tool::Effect {
                bar.push(C::button("solid-layer", "단색 레이어"));
            }
            bar.extend([
                C::button("title", "텍스트"),
                C::button("rect", "사각형"),
                C::button("ellipse", "원"),
                C::choice("pen", "펜", self.pen),
            ]);
            if self.session.clip().is_some_and(|c| c.visual(&self.session)) {
                bar.push(C::button("key", "키 추가"));
            }
            if self.doc().tool == Tool::Ani {
                bar.extend([
                    C::choice("cel", "한 프레임", self.cel),
                    C::choice("onion", "어니언 스킨", self.onion),
                ]);
            }
            bar.push(C::choice("keying", "자동 키", self.keying));
        }
        bar.extend([
            C::Separator,
            C::button("zoom-", "축소"),
            C::button("fit", "전체"),
            C::button("zoom+", "확대"),
        ]);
        if self.sound() {
            bar.push(C::export("wav", "WAV 내보내기", "wav"))
        } else if self.doc().tool == Tool::Ani {
            bar.push(C::export("gif", "GIF 내보내기", "gif"))
        } else {
            bar.push(C::export("mp4", "MP4 내보내기", "mp4"))
        }
        bar
    }
    pub(super) fn inspector(&self) -> Vec<C> {
        if self.recorder.is_some() {
            return vec![
                C::section("마이크 녹음 중"),
                C::note(format!(
                    "트랙 {} · {}부터",
                    self.session.layer().unwrap_or(0) + 1,
                    stamp(self.time)
                )),
                C::note(
                    "Space 또는 Esc로 끝내고 클립으로 추가합니다. 저장하거나 탭을 바꿔도 녹음이 끝납니다.",
                ),
                C::choice("record", "녹음 끝내기", true),
            ];
        }
        let d = self.doc();
        let mut out = vec![
            C::section("재생 헤드"),
            field("time", "위치 (초)", self.time),
        ];
        if d.tool == Tool::Ani {
            out.push(C::field(
                "frame",
                "프레임",
                (self.time / d.frame()).round() as u64 + 1,
            ));
        }
        if !d.clips.is_empty() {
            out.push(C::button("split-all", "모든 트랙 분할 · ⇧S"));
            if d.tool == Tool::Film {
                out.extend([
                    C::choice("snap", "편집점·마커에 맞춤", self.snapping),
                    C::button("close-gap", "선택 트랙의 빈틈 닫기"),
                    C::note("클립 사이를 클릭한 뒤 빈틈을 닫으면 동기화된 트랙도 함께 당겨집니다."),
                ]);
            }
        }

        out.push(C::section("구간 선택"));
        let [a, b] = self.range.unwrap_or([0., d.duration()]);
        if !d.clips.is_empty() {
            out.extend([
                field("range-start", "구간 시작", a),
                field("range-end", "구간 끝", b),
                C::button("range-in", "여기서 시작 · ⇧I"),
                C::button("range-out", "여기까지 · ⇧O"),
            ]);
        }
        if self.range.is_some() {
            out.extend([
                C::note(format!("선택한 구간 {:.3}초", b - a)),
                C::button("range-keep", "모든 트랙에 구간만 유지"),
                C::button("range-delete", "모든 트랙에서 구간 삭제"),
            ]);
            if self.sound() || self.session.assets.iter().any(|a| a.audio.is_some()) {
                out.push(C::export("range-wav", "선택 구간 WAV", "wav"));
            }
            if !self.sound() {
                if self.session.clip().is_some() {
                    out.push(C::button("trim", "선택한 클립에 구간만 유지"));
                }
                out.push(C::export("range-mp4", "선택 구간 MP4", "mp4"));
            }
            out.push(C::button("clear-range", "구간 선택 해제"));
        }
        out.push(C::section("마커"));
        out.push(C::button(
            "marker",
            if self.range.is_some() {
                "구간 마커 저장"
            } else {
                "마커 추가 · ⇧M"
            },
        ));
        if !d.markers.is_empty() {
            out.extend([
                C::button("prev-marker", "이전 마커"),
                C::button("next-marker", "다음 마커"),
            ]);
            if let Some(i) = self.marker_index() {
                out.push(C::field("marker-name", "마커 이름", &d.markers[i].name));
                out.push(C::button("remove-marker", "현재 마커 삭제"));
            }
        }
        let timeline = out;
        let mut out = vec![];
        if let Some(c) = self.session.clip() {
            let visual = c.visual(&self.session);
            let audio = c.asset(&self.session).is_some_and(|a| a.audio.is_some());
            out.push(C::section("선택한 클립"));
            if let Source::Title(t) = &c.source {
                out.push(C::field("text", "텍스트", t));
            } else {
                out.push(C::field("name", "이름", &c.name));
            }
            if let Source::Missing(name) = &c.source {
                out.push(C::note(format!("원본 필요 • {}", short(name, 19))));
                out.push(C::files("relink", "원본 다시 연결", false));
            }
            if audio && visual {
                out.push(C::choice("mute-audio", "오디오만 끄기", c.audio_off));
                if !c.audio_off {
                    out.push(C::button("detach-audio", "오디오 트랙 분리"));
                }
            }
            if visual {
                let pose = c.pose_at(self.time);
                let camera = matches!(c.source, Source::Camera);
                match c.source {
                    Source::Camera => out.push(C::note(
                        "맨 위 카메라로 장면 전체를 봅니다. 캔버스를 끌어 이동하세요.",
                    )),
                    Source::Light => out.push(C::note("아래 레이어의 밝기를 타원형으로 높입니다.")),
                    Source::Adjustment => {
                        out.push(C::note("사각형 안의 아래 레이어에 색상 보정을 적용합니다."))
                    }
                    _ => {}
                }
                if !matches!(
                    c.source,
                    Source::Media(_) | Source::Camera | Source::Adjustment
                ) {
                    out.push(color("color", "색상", c.color));
                }
                if matches!(c.source, Source::Stroke(_) | Source::Vector(_, false)) {
                    out.push(field("stroke", "두께 (px)", c.stroke_width));
                }
                out.extend([
                    field("x", "가로 위치 %", pose.x),
                    field("y", "세로 위치 %", pose.y),
                    field("w", if camera { "확대 %" } else { "너비 %" }, pose.w),
                ]);
                if !camera {
                    out.push(field("h", "높이 %", pose.h));
                }
                out.extend([
                    field("angle", "회전 °", pose.angle),
                    field(
                        "alpha",
                        if c.source.is_effect() {
                            "강도 %"
                        } else {
                            "불투명도 %"
                        },
                        pose.alpha,
                    ),
                ]);
                if !c.source.is_effect() {
                    out.push(C::button(
                        "blend",
                        format!(
                            "혼합 · {}",
                            match c.blend {
                                Blend::Normal => "표준",
                                Blend::Add => "더하기",
                                Blend::Multiply => "곱하기",
                                Blend::Screen => "스크린",
                            }
                        ),
                    ));
                }
                if matches!(c.source, Source::Adjustment) {
                    out.extend([
                        field("brightness", "밝기 ±100", c.brightness),
                        field("contrast", "대비 %", c.contrast),
                        field("saturation", "채도 %", c.saturation),
                    ]);
                }
                out.extend([
                    C::section(format!("키프레임 {}개", c.keys.len())),
                    C::choice("keying", "자동 키프레임", self.keying),
                    C::button("key", "현재 포즈에 키 추가"),
                    C::button("unkey", "현재 키 삭제"),
                    C::button("prev-key", "이전 키"),
                    C::button("next-key", "다음 키"),
                    C::button(
                        "ease",
                        format!(
                            "보간 · {}",
                            match c.ease {
                                Ease::Linear => "선형",
                                Ease::Smooth => "부드럽게",
                                Ease::Hold => "정지",
                            }
                        ),
                    ),
                    C::button("clear-keys", "키 모두 제거"),
                    C::section("모션"),
                ]);
                if camera {
                    out.push(C::button("push-in", "서서히 확대"));
                } else {
                    out.extend([
                        C::button("enter", "왼쪽에서 등장"),
                        C::button("rise", "떠오르며 등장"),
                        C::button("exit", "오른쪽으로 퇴장"),
                        C::button("zoom-in", "확대 등장"),
                        C::button("spin", "한 바퀴 회전"),
                    ]);
                }
            }
            if audio && !c.audio_off {
                out.extend([
                    C::section("클립 믹서"),
                    field("gain", "볼륨 dB", c.gain),
                    field("pan", "좌우 ±100", c.pan),
                    C::button("normalize", "원본 피크를 −1 dB로 맞춤"),
                    C::section("오디오 효과"),
                    field("stereo-width", "스테레오 폭 %", c.fx.width),
                    C::choice("audio-swap", "좌우 채널 교환", c.fx.swap),
                    C::choice("audio-invert", "극성 반전", c.fx.invert),
                    field("echo-level", "에코 크기 %", c.fx.echo),
                    field("echo-delay", "간격 (ms)", c.fx.delay_ms),
                    C::field("echo-count", "반복 (1~8)", c.fx.repeat),
                    C::note("에코는 클립 끝에서 멈춥니다."),
                    C::button("audio-reset", "오디오 효과 초기화"),
                ]);
            }
            out.extend([
                C::section("타이밍"),
                field("start", "시작 (초)", c.start),
                field("length", "길이 (초)", c.length),
            ]);
            if c.asset(&self.session).is_some_and(|a| a.length.is_some()) {
                out.extend([
                    field("offset", "원본 시작", c.offset),
                    field("speed", "속도 %", c.speed * 100.),
                    C::choice("reverse", "역재생", c.reverse),
                ]);
            }
            out.extend([
                field("fade-in", "페이드 인", c.fade_in),
                field("fade-out", "페이드 아웃", c.fade_out),
                C::button("crossfade", "앞 클립과 디졸브"),
                C::button("in", "재생 헤드 앞 자르기"),
                C::button("out", "재생 헤드 뒤 자르기"),
                C::button("ripple-delete", "삭제 후 같은 트랙 당기기"),
                C::field("layer", "트랙 번호", c.layer + 1),
                C::button("up", "한 층 앞으로"),
                C::button("down", "한 층 뒤로"),
                C::choice("mute", "비활성화", c.muted),
            ]);
            if !c.source.is_effect() {
                out.push(C::choice("solo", "이 클립만", c.solo));
            }
            if matches!(c.source, Source::Media(_)) && visual {
                out.extend([
                    C::section("화면 자르기"),
                    field("crop-l", "왼쪽 %", c.crop[0]),
                    field("crop-r", "오른쪽 %", c.crop[2]),
                    field("crop-t", "위 %", c.crop[1]),
                    field("crop-b", "아래 %", c.crop[3]),
                    C::button("reset-crop", "자르기 초기화"),
                    C::button("fit-picture", "화면에 맞추기"),
                    C::button("fill-picture", "화면 채우기"),
                    C::section("색상 보정"),
                    field("brightness", "밝기 ±100", c.brightness),
                    field("contrast", "대비 %", c.contrast),
                    field("saturation", "채도 %", c.saturation),
                ]);
            }
            if d.tool == Tool::Ani {
                out.push(C::field(
                    "frame-count",
                    "프레임 수",
                    (c.length / d.frame()).round().max(1.) as u64,
                ));
                out.push(C::button("next-cel", "다음 프레임에 복제"));
            }
        } else {
            out.push(C::section("클립 편집"));
            if d.tool == Tool::Ani {
                out.push(C::button("fly-title", "움직이는 제목 추가"));
            }
            if d.tool == Tool::Effect {
                out.push(C::button("title-card", "배경과 제목 추가"));
            }
            out.push(C::note(if self.sound() {
                "미디어를 넣고 파형 위를 드래그해 구간을 선택하세요."
            } else {
                "미디어를 넣거나 캔버스에 도형과 텍스트를 추가하세요."
            }));
        }
        let clip = out;
        let mut out = vec![C::section("트랙 믹서")];
        if self.sound() || d.tool == Tool::Film {
            out.push(C::button("track-add", "트랙 추가"));
            if self.sound() {
                out.push(C::button("podcast", "대화 녹음용 트랙 3개"));
            }
            out.push(C::note("타임라인 왼쪽 번호로 트랙을 선택하세요."));
        }
        if let Some(layer) = self.session.layer() {
            let track = d.track(layer);
            out.extend([
                C::section(format!("트랙 {} · 전체 클립", layer + 1)),
                C::field("track-name", "트랙 이름", &track.name),
                C::choice("track-mute", "트랙 끄기", track.muted),
                C::choice("track-solo", "이 트랙만", track.solo),
            ]);
            if d.tool == Tool::Film {
                out.push(C::choice(
                    "sync-lock",
                    "빈틈 닫기 동기화 잠금",
                    !track.sync_unlocked,
                ));
            }
            if self.sound()
                || d.clips.iter().any(|other| {
                    other.layer == layer
                        && other
                            .asset(&self.session)
                            .is_some_and(|a| a.audio.is_some())
                })
            {
                out.extend([
                    field("track-gain", "트랙 dB", track.gain),
                    field("track-pan", "좌우 ±100", track.pan),
                    C::choice("track-mono", "모노로 믹스", track.mono),
                ]);
            }
        }
        if self.session.layer().is_none() && !self.sound() && d.tool != Tool::Film {
            out.push(C::note("타임라인에서 클립을 선택해 트랙을 조정하세요."));
        }
        out.extend([
            C::field("rate", "샘플 Hz", d.rate),
            C::note("44100 또는 48000 Hz"),
        ]);
        let mixer = out;
        let mut out = vec![];
        if !self.sound() {
            out.push(C::section("장면과 효과"));
            if d.tool == Tool::Ani && self.session.clip().is_some() {
                out.push(C::button("fly-title", "움직이는 제목 추가"));
            }
            if d.tool == Tool::Effect && self.session.clip().is_some() {
                out.push(C::button("title-card", "배경과 제목 추가"));
            }
            out.extend([
                C::button("camera", "카메라 추가"),
                C::button("light", "조명 추가"),
                C::button("adjustment", "색상 조정 레이어 추가"),
                C::section("그리기"),
                color("pen-color", "펜 색상", self.pen_color),
                field("pen-width", "펜 두께 (px)", self.pen_width),
                C::button("star", "별"),
                C::button("triangle", "삼각형"),
                C::section("화면"),
                C::field("width", "너비 px", d.width),
                C::field("height", "높이 px", d.height),
                C::field("fps", "초당 프레임", d.fps),
                color("background", "배경", d.background),
                C::choice("transparent", "투명 배경 · 이미지", d.transparent),
            ]);
        }
        let stage = out;
        let mut out = vec![C::section("미디어 보관함")];
        if !self.sound() {
            out.push(C::files("import-frames", "이미지 시퀀스 추가", true));
        }
        if self.session.assets.is_empty() {
            out.push(C::note("파일을 여기에 끌어 놓으세요."));
        } else {
            let unused = self.session.used_assets().iter().filter(|v| !**v).count();
            if unused > 0 {
                out.push(C::note(format!(
                    "사용하지 않는 파일 {unused}개도 프로젝트에 저장됩니다."
                )));
                out.push(C::button("remove-unused", "미사용 파일을 보관함에서 제거"));
            }
            out.push(C::note("파일을 눌러 현재 위치에 다시 추가합니다."));
            for (index, asset) in self.session.assets.iter().enumerate() {
                out.push(C::button(format!("asset-{index}"), short(&asset.name, 20)));
                if let Some(msg) = &asset.warning {
                    out.push(C::note(msg));
                }
            }
        }
        let library = out;
        let mut out = vec![C::section("내보내기")];
        if !self.sound() {
            out.extend([
                C::export("mp4", "MP4 · H.264 + AAC", "mp4"),
                C::export("gif", "애니메이션 GIF", "gif"),
                C::export("apng", "애니메이션 PNG", "apng"),
                C::export("webp", "애니메이션 WebP", "webp"),
                C::export("vector-lottie", "Lottie · 도형·글자 윤곽선", "json"),
                C::export("lottie", "Lottie · PNG 시퀀스", "json"),
                C::export("svg", "SVG · 글자·미디어·효과는 PNG", "svg"),
                C::export("png", "현재 프레임 PNG", "png"),
                C::export("frames", "프레임 PNG 묶음", "zip"),
            ]);
        }
        if d.tool == Tool::Film && d.clips.iter().any(|c| matches!(c.source, Source::Title(_))) {
            out.extend([
                C::export("srt", "자막 SRT", "srt"),
                C::export("vtt", "자막 WebVTT", "vtt"),
            ]);
        }
        if self.sound() || self.session.assets.iter().any(|a| a.audio.is_some()) {
            out.extend([
                C::export("wav", "WAV", "wav"),
                C::export("flac", "FLAC", "flac"),
                C::export("mp3", "MP3", "mp3"),
                C::export("m4a", "M4A · AAC", "m4a"),
            ]);
        }
        // Keep every live command searchable. A panel promotes its group to
        // the top while retaining scroll access to the other groups.
        let mut groups = [
            (Panel::Clip, clip),
            (Panel::Timeline, timeline),
            (Panel::Stage, stage),
            (Panel::Mixer, mixer),
            (Panel::Output, out),
            (Panel::Library, library),
        ];
        groups.sort_by_key(|(panel, _)| *panel != self.panel);
        groups.into_iter().flat_map(|(_, items)| items).collect()
    }
}
