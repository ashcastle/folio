//! A connection draft owns its inputs. Switching providers discards the
//! entire draft, including unfinished composition and any masked credential.
use super::{
    provider::{Connection, Service},
    *,
};
use zeroize::Zeroizing;

pub(super) struct Settings {
    pub(super) service: Service,
    model: Entity<Editor>,
    port: Option<Entity<Editor>>,
    key: Option<Entity<Editor>>,
    fetching: bool,
    catalog: Option<(u16, Vec<String>)>,
    offset: usize,
}

fn field(value: &str, masked: bool, cx: &mut Context<Portable>) -> Result<Entity<Editor>> {
    let mut doc = Document::blank(Kind::Text, 0)?;
    doc.update(0, value.into());
    Ok(cx.new(|cx| {
        let mut editor = Editor::search_field(doc, cx);
        editor.zoom = 85;
        if masked {
            editor.mask();
        }
        editor
    }))
}

impl Settings {
    pub(super) fn open(
        service: Service,
        active: Option<&Connection>,
        w: &mut Window,
        cx: &mut Context<Portable>,
    ) -> Result<Self> {
        let current = active.filter(|c| c.service() == service);
        let initial = if service == Service::Router {
            "openrouter/auto"
        } else {
            ""
        };
        let model = field(current.map_or(initial, |c| c.model()), false, cx)?;
        let port = service
            .default_port()
            .map(|default| {
                field(
                    &current.map_or(default, |c| c.port()).to_string(),
                    false,
                    cx,
                )
            })
            .transpose()?;
        let key = service.remote().then(|| field("", true, cx)).transpose()?;
        model.update(cx, |e, cx| e.focus_query(None, w, cx));
        Ok(Self {
            service,
            model,
            port,
            key,
            fetching: false,
            catalog: None,
            offset: 0,
        })
    }

    fn fields(&self) -> impl Iterator<Item = &Entity<Editor>> {
        std::iter::once(&self.model)
            .chain(&self.port)
            .chain(&self.key)
    }

    pub(super) fn focused(&self, w: &Window, cx: &App) -> Option<&Entity<Editor>> {
        self.fields().find(|e| e.read(cx).focus.is_focused(w))
    }

    pub(super) fn advance(
        &self,
        current: &Entity<Editor>,
        backwards: bool,
        w: &mut Window,
        cx: &mut Context<Portable>,
    ) {
        let fields: Vec<_> = self.fields().collect();
        let index = fields.iter().position(|e| *e == current).unwrap_or(0);
        let step = if backwards { fields.len() - 1 } else { 1 };
        let next = fields[(index + step) % fields.len()];
        w.focus(&next.read(cx).focus.clone(), cx);
    }

    pub(super) fn apply(
        &mut self,
        w: &mut Window,
        cx: &mut Context<Portable>,
    ) -> Result<Connection> {
        for e in self.fields() {
            e.update(cx, |e, cx| e.commit_composition(w, cx));
        }
        let port = if self.port.is_some() {
            self.number(cx)?
        } else {
            0
        };
        self.service
            .check_model(self.model.read(cx).buffer.text())?;
        let key = match &self.key {
            None => Zeroizing::default(),
            Some(e) => e.update(cx, |e, _| Zeroizing::new(e.take_value())),
        };
        let connection =
            Connection::new(self.service, self.model.read(cx).buffer.text(), port, key);
        if connection.is_err()
            && let Some(key) = &self.key
        {
            w.focus(&key.read(cx).focus.clone(), cx);
        }
        connection
    }

    fn number(&self, cx: &App) -> Result<u16> {
        self.port
            .as_ref()
            .and_then(|e| e.read(cx).buffer.text().parse::<u16>().ok())
            .filter(|n| *n >= 1024)
            .context("로컬 포트는 1024~65535 사이로 입력하세요.")
    }

    pub(super) fn list(&mut self, w: &mut Window, cx: &mut Context<Portable>) -> Result<()> {
        let Some(field) = self.port.clone() else {
            return Ok(());
        };
        if self.fetching {
            return Ok(());
        }
        field.update(cx, |e, cx| e.commit_composition(w, cx));
        let number = self.number(cx)?;
        let service = self.service;
        self.fetching = true;
        self.catalog = None;
        self.offset = 0;
        cx.spawn_in(w, async move |desk, cx| {
            let result = cx
                .background_spawn(async move { service.local_models(number) })
                .await;
            let _ = desk.update_in(cx, |desk, _, cx| {
                if let Some(panel) = &mut desk.writing
                    && let Some(draft) = &mut panel.settings
                    && draft.port.as_ref() == Some(&field)
                {
                    draft.fetching = false;
                    if draft.number(cx).ok() == Some(number) {
                        match result {
                            Ok(models) => draft.catalog = Some((number, models)),
                            Err(e) => panel.notice = e.to_string(),
                        }
                    }
                    cx.notify();
                }
            });
        })
        .detach();
        Ok(())
    }

    pub(super) fn turn_page(&mut self, offset: usize) {
        if self
            .catalog
            .as_ref()
            .is_some_and(|(_, ids)| offset < ids.len())
        {
            self.offset = offset;
        }
    }

    pub(super) fn controls(
        &self,
        button: &impl Fn(&'static str, &'static str, Op, bool) -> Stateful<Div>,
        cx: &Context<Portable>,
    ) -> Stateful<Div> {
        let mut providers = row();
        for service in Service::ALL {
            providers = providers.child(button(
                service.label(),
                service.label(),
                Op::Provider(service),
                self.service == service,
            ));
        }
        let mut body = div()
            .id("writing-settings-content")
            .flex()
            .flex_col()
            .min_h_0()
            .flex_1()
            .overflow_y_scroll()
            .gap(px(8.))
            .child(label("AI 연결 설정 · 글쓰기 패널을 닫으면 초기화됩니다."))
            .child(providers);
        if let Some(port) = &self.port {
            body = body.child(label("로컬 서버 · 127.0.0.1 포트"))
                .child(input(port, 36.))
                .child(label("이 컴퓨터의 신뢰하는 서버만 사용하세요. 서버가 외부로 요청을 전달할 수 있습니다."));
        } else {
            body = body.child(detail(self.service.destination(0)));
        }
        let title = if self.service == Service::Codex {
            "모델 ID · 비우면 CLI 기본 모델"
        } else {
            "모델 ID"
        };
        body = body.child(label(title)).child(input(&self.model, 42.));
        if self.port.is_some() {
            body = if self.fetching {
                body.child(label("로컬 모델 목록을 불러오는 중…"))
            } else {
                body.child(row().child(button(
                    "writing-models",
                    "로컬 모델 목록 조회",
                    Op::Models,
                    false,
                )))
            };
            if let Some((port, models)) = &self.catalog
                && self.number(cx).ok() == Some(*port)
            {
                const PAGE: usize = 6;
                for (index, model) in models.iter().enumerate().skip(self.offset).take(PAGE) {
                    let selection = model.clone();
                    let field = self.model.clone();
                    body = body.child(
                        div()
                            .id(("writing-model", index))
                            .cursor_pointer()
                            .flex_none()
                            .rounded(px(5.))
                            .bg(rgb(0xe4edf9))
                            .px(px(6.))
                            .py(px(3.))
                            .child(model.clone())
                            .on_click(cx.listener(move |_, _: &ClickEvent, w, cx| {
                                field.update(cx, |e, cx| e.focus_query(Some(&selection), w, cx));
                                cx.stop_propagation();
                            })),
                    );
                }
                let mut paging = row();
                if self.offset >= PAGE {
                    paging = paging.child(button(
                        "writing-prev",
                        "이전",
                        Op::ModelPage(self.offset - PAGE),
                        false,
                    ));
                }
                if self.offset + PAGE < models.len() {
                    paging = paging.child(button(
                        "writing-next",
                        "다음",
                        Op::ModelPage(self.offset + PAGE),
                        false,
                    ));
                }
                body = body.child(paging);
            }
        }
        if let Some(key) = &self.key {
            body = body
                .child(label("API 키 · 연결을 설정할 때마다 새로 입력하세요."))
                .child(input(key, 42.))
                .child(label(
                    "키는 선택한 서비스에만 전송하며 파일에 저장하지 않습니다.",
                ));
        }
        if self.service == Service::Router {
            body = body.child(label(
                "OpenRouter가 모델 제공자에게 요청을 전달합니다. auto는 제공자를 자동 선택합니다.",
            ));
        }
        body.child(label(
            "설정만으로 요청을 보내지 않습니다. 글은 전송 버튼을 누를 때만 보냅니다.",
        ))
    }
}
