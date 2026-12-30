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

impl Media {
    pub(super) fn toolbar(&self) -> Vec<C> {
        let playing = self.player.is_some();
        let mut bar = vec![
            C::files("import", "미디어 추가", true),
            C::button("home", "처음"),
            C::button("prev", "이전"),
            C::choice("play", if playing { "일시 정지" } else { "재생" }, playing),
            C::button("next", "다음"),
            C::choice("loop", "반복", self.looping),
            C::Separator,
            C::button("split", "분할"),
            C::button("duplicate", "복제"),
            C::button("delete", "삭제"),
        ];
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
            bar.extend([
                C::button("title", "텍스트"),
                C::button("rect", "사각형"),
                C::button("ellipse", "원"),
                C::choice("pen", "펜", self.pen),
            ]);
            if self.doc().tool == Tool::Ani {
                bar.extend([
                    C::choice("cel", "한 프레임", self.cel),
                    C::choice("onion", "어니언 스킨", self.onion),
                ]);
            } else {
                bar.push(C::choice("keying", "자동 키", self.keying));
            }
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
        let d = self.doc();
        let mut out = vec![
            C::section("재생 헤드"),
            field("time", "위치 (초)", self.time),
        ];
        if self.pen {
            out.extend([
                C::section("펜"),
                color("pen-color", "색상", self.pen_color),
                field("pen-width", "두께 (px)", self.pen_width),
            ]);
        }
        if let Some([a, b]) = self.range {
            out.extend([
                C::note(format!("선택한 구간 {:.3}초", b - a)),
                C::export("range-wav", "선택 구간 WAV", "wav"),
                C::button("clear-range", "구간 선택 해제"),
            ]);
        }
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
                if !matches!(c.source, Source::Media(_)) {
                    out.push(color("color", "색상", c.color));
                }
                if matches!(c.source, Source::Stroke(_) | Source::Vector(_, false)) {
                    out.push(field("stroke", "두께 (px)", c.stroke_width));
                }
                out.extend([
                    field("x", "가로 위치 %", pose.x),
                    field("y", "세로 위치 %", pose.y),
                    field("w", "너비 %", pose.w),
                    field("h", "높이 %", pose.h),
                    field("angle", "회전 °", pose.angle),
                    field("alpha", "불투명도 %", pose.alpha),
                    C::button(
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
                    ),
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
                    C::button("enter", "왼쪽에서 등장"),
                    C::button("exit", "오른쪽으로 퇴장"),
                    C::button("zoom-in", "확대 등장"),
                    C::button("spin", "한 바퀴 회전"),
                ]);
            }
            if audio && !c.audio_off {
                out.extend([
                    C::section("믹서"),
                    field("gain", "볼륨 dB", c.gain),
                    field("pan", "좌우 ±100", c.pan),
                    C::button("normalize", "피크를 −1 dB로 맞춤"),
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
                C::section("트랙"),
                C::field("layer", "번호", c.layer + 1),
                C::button("up", "한 층 앞으로"),
                C::button("down", "한 층 뒤로"),
                C::choice("mute", "비활성화", c.muted),
                C::choice("solo", "이 클립만", c.solo),
            ]);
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
                out.push(C::button("next-cel", "다음 프레임에 복제"));
            }
        } else {
            out.push(C::note(if self.sound() {
                "미디어를 넣고 파형 위를 드래그해 구간을 선택하세요."
            } else {
                "미디어를 넣거나 캔버스에 도형과 텍스트를 추가하세요."
            }));
        }
        if !self.sound() {
            out.extend([
                C::section("그리기"),
                C::button("star", "별"),
                C::button("triangle", "삼각형"),
                C::section("화면"),
                C::field("width", "너비 px", d.width),
                C::field("height", "높이 px", d.height),
                C::field("fps", "초당 프레임", d.fps),
                color("background", "배경", d.background),
                C::choice("transparent", "투명 배경 · GIF, PNG", d.transparent),
            ]);
        }
        out.extend([
            C::section("오디오"),
            C::field("rate", "샘플 Hz", d.rate),
            C::note("44100 또는 48000 Hz"),
        ]);
        out.push(C::section("미디어 보관함"));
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
        out.push(C::section("내보내기"));
        if !self.sound() {
            out.extend([
                C::export("mp4", "MP4 · H.264 + AAC", "mp4"),
                C::export("gif", "애니메이션 GIF", "gif"),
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
        out
    }
}
