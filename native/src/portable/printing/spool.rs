//! Native printer queues. Looking up a queue is separate from previewing
//! a document, and only the explicit submit button may start a job.
use super::*;
use pdfcraft_engine::print::spool::{self as system, Duplex, Job, Printer, Scaling};

#[derive(Clone, Copy)]
pub(super) enum Change {
    Previous,
    Next,
    More,
    Fewer,
    Duplex,
    Grayscale,
    Send,
}

pub(super) struct Devices {
    queues: Vec<Printer>,
    selected: usize,
    copies: u32,
    duplex: Option<Duplex>,
    gray: bool,
}

impl Devices {
    fn new(queues: Vec<Printer>) -> Self {
        let selected = queues.iter().position(|p| p.default).unwrap_or(0);
        Self {
            queues,
            selected,
            copies: 1,
            duplex: None,
            gray: false,
        }
    }
    fn settings(&self) -> Option<Job> {
        Some(Job {
            printer: Some(self.queues.get(self.selected)?.name.clone()),
            title: "Folio".into(),
            copies: self.copies,
            scaling: Scaling::ShrinkToFit,
            duplex: self.duplex,
            grayscale: self.gray,
            ..Default::default()
        })
    }
    fn change(&mut self, c: Change) {
        let len = self.queues.len().max(1);
        match c {
            Change::Previous | Change::Next => {
                let offset = if matches!(c, Change::Next) {
                    1
                } else {
                    len - 1
                };
                self.selected = (self.selected + offset) % len;
                self.duplex = None;
            }
            Change::More => self.copies = (self.copies + 1).min(99),
            Change::Fewer => self.copies = self.copies.saturating_sub(1).max(1),
            Change::Duplex => {
                self.duplex = match self.duplex {
                    None => Some(Duplex::Off),
                    Some(Duplex::Off)
                        if self
                            .queues
                            .get(self.selected)
                            .is_some_and(|p| p.two_sided != Some(false)) =>
                    {
                        Some(Duplex::LongEdge)
                    }
                    Some(Duplex::LongEdge) => Some(Duplex::ShortEdge),
                    _ => None,
                }
            }
            Change::Grayscale => self.gray = !self.gray,
            Change::Send => {}
        }
    }
    pub(super) fn render(&self, cx: &Context<Portable>) -> Div {
        let root = div()
            .flex()
            .flex_col()
            .h(px(84.))
            .flex_none()
            .bg(rgb(0xf5f8fe))
            .gap(px(4.))
            .p(px(8.));
        let Some(current) = self.queues.get(self.selected) else {
            return root
                .items_center()
                .justify_center()
                .child("사용 가능한 프린터가 없습니다. 프린터를 연결한 뒤 인쇄를 다시 누르세요.");
        };
        let b = |id, icon, label, action| control(id, icon, label, Op::Job(action), cx);
        let queue = div()
            .flex()
            .items_center()
            .gap(px(4.))
            .child("프린터")
            .child(b("printer-prev", "prev", "이전 프린터", Change::Previous))
            .child(
                div()
                    .id("printer-name")
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .tooltip(icons::hint(current.name.clone()))
                    .child(current.name.clone()),
            )
            .child(b("printer-next", "next", "다음 프린터", Change::Next))
            .child(b(
                "printer-fewer",
                "minus",
                "인쇄 매수 줄이기",
                Change::Fewer,
            ))
            .child(format!("{}부", self.copies))
            .child(b("printer-more", "plus", "인쇄 매수 늘리기", Change::More));
        let side = match self.duplex {
            None => "프린터 기본값",
            Some(Duplex::Off) => "단면",
            Some(Duplex::LongEdge) => "양면 · 긴 쪽",
            Some(Duplex::ShortEdge) => "양면 · 짧은 쪽",
        };
        let options =
            div()
                .flex()
                .items_center()
                .gap(px(4.))
                .child(b("printer-duplex", "layout", "단면 또는 양면", Change::Duplex).child(side))
                .child(
                    b("printer-gray", "preview", "흑백 전환", Change::Grayscale)
                        .child(if self.gray { "흑백" } else { "기본 색상" }),
                )
                .child(div().flex_1())
                .child(
                    b(
                        "printer-send",
                        "print",
                        "선택한 프린터로 전송",
                        Change::Send,
                    )
                    .bg(rgb(0xcde4ff))
                    .child(format!("전체 쪽 {}부 인쇄", self.copies)),
                );
        root.child(queue).child(options)
    }
}

impl Portable {
    pub(super) fn find_printers(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.busy = true;
        self.status = "프린터를 찾는 중…".into();
        cx.notify();
        cx.spawn_in(w, async move |desk, cx| {
            let devices = cx
                .background_spawn(async { Devices::new(system::printer_queues()) })
                .await;
            let _ = desk.update_in(cx, |d, w, cx| {
                if let Some(view) = &mut d.print_view {
                    view.devices = Some(devices);
                }
                d.print_done(Ok(()), w, cx);
            });
        })
        .detach();
    }

    pub(super) fn job_change(&mut self, c: Change, w: &mut Window, cx: &mut Context<Self>) {
        let Some(view) = self.print_view.as_mut() else {
            return;
        };
        let Some(devices) = view.devices.as_mut() else {
            return;
        };
        if !matches!(c, Change::Send) {
            devices.change(c);
            return;
        }
        let Some(job) = devices.settings() else {
            return;
        };
        let pdf = view.sheet.pdf.clone();
        self.busy = true;
        self.status = "프린터에 보내는 중…".into();
        cx.notify();
        cx.spawn_in(w, async move |desk, cx| {
            let result = cx
                .background_spawn(async move {
                    system::submit(&pdf, &job)
                        .map(|_| ())
                        .context("프린터로 보낼 수 없습니다. 프린터 상태와 인쇄 설정을 확인하세요.")
                })
                .await;
            let _ = desk.update_in(cx, |d, w, cx| {
                let sent = result.is_ok();
                d.print_done(result, w, cx);
                if sent {
                    d.close_preview(w, cx);
                    if !d.busy {
                        d.status = "프린터에 보냈습니다.".into();
                    }
                }
            });
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_selection_copies_duplex_and_color_are_explicit() {
        let make = |name: &str, default: bool| Printer {
            name: name.into(),
            description: String::new(),
            default,
            two_sided: Some(default),
        };
        let mut d = Devices::new(vec![make("A", false), make("B", true)]);
        assert_eq!(d.settings().unwrap().printer.as_deref(), Some("B"));
        d.change(Change::Fewer);
        assert_eq!(d.copies, 1);
        d.change(Change::More);
        d.change(Change::Duplex);
        d.change(Change::Duplex);
        d.change(Change::Grayscale);
        let job = d.settings().unwrap();
        assert_eq!(job.copies, 2);
        assert_eq!(job.duplex, Some(Duplex::LongEdge));
        assert!(job.grayscale);
        d.change(Change::Next);
        assert_eq!(d.settings().unwrap().printer.as_deref(), Some("A"));
        assert_eq!(d.duplex, None);
        d.change(Change::Duplex);
        d.change(Change::Duplex);
        assert_eq!(d.duplex, None);
        assert!(Devices::new(vec![]).settings().is_none());
    }
}
