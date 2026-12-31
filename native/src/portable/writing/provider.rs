//! Fixed provider destinations. Neither the document nor a model name can
//! select an origin. Each explicit request gets a new agent and no cookie jar.
use super::adapter::{self, INVALID, WIRE_LIMIT};
use anyhow::{Result, anyhow, ensure};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use zeroize::Zeroizing;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Service {
    Codex,
    Ollama,
    Studio,
    Router,
    OpenAI,
    Gemini,
    DeepSeek,
    Nous,
}
use Service::*;

impl Service {
    pub(super) const ALL: [Self; 8] = [
        Codex, Ollama, Studio, Router, OpenAI, Gemini, DeepSeek, Nous,
    ];

    pub(super) fn label(self) -> &'static str {
        match self {
            Codex => "Codex CLI",
            Ollama => "Ollama",
            Studio => "LM Studio",
            Router => "OpenRouter",
            OpenAI => "OpenAI API",
            Gemini => "Gemini",
            DeepSeek => "DeepSeek",
            Nous => "Nous Portal",
        }
    }

    pub(super) fn default_port(self) -> Option<u16> {
        match self {
            Ollama => Some(11434),
            Studio => Some(1234),
            _ => None,
        }
    }

    pub(super) fn remote(self) -> bool {
        self != Codex && self.default_port().is_none()
    }

    pub(super) fn check_model(self, model: &str) -> Result<()> {
        ensure!(
            valid_model(model) || (self == Codex && model.is_empty()),
            "모델 ID를 영문·숫자로 시작하는 120자 이내로 입력하세요."
        );
        Ok(())
    }

    pub(super) fn destination(self, port: u16) -> String {
        match self {
            Codex => super::caption("OpenAI · 기존 CLI 로그인").into(),
            Ollama | Studio => format!("http://127.0.0.1:{port}/v1"),
            Router => "https://openrouter.ai/api/v1".into(),
            OpenAI => "https://api.openai.com/v1".into(),
            Gemini => "https://generativelanguage.googleapis.com/v1beta/openai".into(),
            DeepSeek => "https://api.deepseek.com/v1".into(),
            Nous => "https://inference-api.nousresearch.com/v1".into(),
        }
    }

    // Model discovery is deliberately loopback-only: no document, prompt,
    // bearer credential or ambient account is needed to list local models.
    pub(super) fn local_models(self, port: u16) -> Result<Vec<String>> {
        ensure!(
            self.default_port().is_some() && port >= 1024,
            "로컬 서버와 포트를 확인하세요."
        );
        let response = agent(false, 18)
            .get(format!("{}/models", self.destination(port)))
            .call();
        let bytes = read(response, 12 * 1024 * 1024)?;
        #[derive(serde::Deserialize)]
        struct Catalog {
            data: Vec<Model>,
        }
        #[derive(serde::Deserialize)]
        struct Model {
            id: String,
        }
        let catalog: Catalog = serde_json::from_slice(&bytes)
            .map_err(|_| anyhow!("모델 목록 형식이 올바르지 않습니다."))?;
        let mut models: Vec<_> = catalog
            .data
            .into_iter()
            .map(|m| m.id)
            .filter(|id| valid_model(id))
            .take(5000)
            .collect();
        models.sort_unstable();
        models.dedup();
        ensure!(
            !models.is_empty(),
            "모델이 없습니다. 모델 ID를 직접 입력하세요."
        );
        Ok(models)
    }
}

// Never serialize or debug-print a connection. A key is scoped to one
// immutable service and may outlive the panel only during an in-flight call.
#[derive(Clone)]
pub(super) struct Connection {
    service: Service,
    model: String,
    port: u16,
    key: Option<Arc<Zeroizing<String>>>,
}

impl Default for Connection {
    fn default() -> Self {
        Self {
            service: Codex,
            model: String::new(),
            port: 0,
            key: None,
        }
    }
}

fn valid_model(model: &str) -> bool {
    model.len() <= 120
        && !model.contains("://")
        && !model.starts_with("sk-")
        && !model.starts_with("AIzaSy")
        && model
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_:/+".contains(&b))
}

impl Connection {
    pub(super) fn new(
        service: Service,
        model: &str,
        port: u16,
        key: Zeroizing<String>,
    ) -> Result<Self> {
        service.check_model(model)?;
        if service.default_port().is_some() {
            ensure!(port >= 1024, "로컬 포트는 1024~65535 사이로 입력하세요.");
        }
        let key = if service.remote() {
            ensure!(
                (8..=4096).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_graphic()),
                "공백 없는 API 키를 입력하세요."
            );
            ensure!(
                !model.contains(key.as_str()),
                "모델 ID에 API 키를 넣을 수 없습니다."
            );
            Some(Arc::new(key))
        } else {
            ensure!(key.is_empty(), "이 연결에는 API 키를 사용할 수 없습니다.");
            None
        };
        Ok(Self {
            service,
            model: model.into(),
            port,
            key,
        })
    }

    pub(super) fn service(&self) -> Service {
        self.service
    }
    pub(super) fn model(&self) -> &str {
        &self.model
    }
    pub(super) fn port(&self) -> u16 {
        self.port
    }

    pub(super) fn summary(&self) -> String {
        let model = if self.model.is_empty() {
            super::caption("CLI 기본 모델")
        } else {
            &self.model
        };
        format!(
            "{} · {model}\n{}",
            self.service.label(),
            self.service.destination(self.port)
        )
    }

    fn payload(&self, instruction: &str, source: &str) -> Result<String> {
        let data = adapter::data(instruction, source)?;
        Ok(json!({
            "model": self.model, "stream": false,
            "messages": [
                {"role":"system", "content": adapter::SYSTEM},
                {"role":"user", "content": data}
            ]
        })
        .to_string())
    }

    fn authorization(&self) -> Result<Option<ureq::http::HeaderValue>> {
        ensure!(
            self.service.remote() == self.key.is_some(),
            "AI 연결을 다시 설정하세요."
        );
        let Some(key) = &self.key else {
            return Ok(None);
        };
        let auth = Zeroizing::new(format!("Bearer {}", key.as_str()));
        let mut header = ureq::http::HeaderValue::from_bytes(auth.as_bytes())
            .map_err(|_| anyhow!("API 키를 확인하세요."))?;
        header.set_sensitive(true);
        Ok(Some(header))
    }

    pub(super) fn propose(
        &self,
        instruction: &str,
        source: &str,
        cancel: &AtomicBool,
    ) -> Result<String> {
        if self.service == Codex {
            return adapter::propose(instruction, source, cancel, &self.model);
        }
        check(cancel)?;
        let payload = self.payload(instruction, source)?;
        let endpoint = self.service.destination(self.port);
        let agent = agent(self.service.remote(), 110);
        let mut request = agent
            .post(format!("{endpoint}/chat/completions"))
            .content_type("application/json");
        if let Some(header) = self.authorization()? {
            request = request.header("Authorization", header);
        }
        check(cancel)?;
        let response = request.send(payload.as_bytes());
        check(cancel)?;
        let bytes = read(response, 2 * WIRE_LIMIT)?;
        check(cancel)?;
        let text = parse(&bytes)?;
        ensure!(
            !self
                .key
                .as_ref()
                .is_some_and(|key| text.contains(key.as_str())),
            "{INVALID}"
        );
        Ok(text)
    }
}

fn check(cancel: &AtomicBool) -> Result<()> {
    ensure!(!cancel.load(Ordering::Acquire), "작성 요청을 취소했습니다.");
    Ok(())
}

fn agent(https: bool, seconds: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .proxy(None)
        .https_only(https)
        .max_redirects(0)
        .max_idle_connections(0)
        .http_status_as_error(false)
        .accept_encoding("identity")
        .timeout_global(Some(Duration::from_secs(seconds)))
        .timeout_resolve(Some(Duration::from_secs(8)))
        .timeout_connect(Some(Duration::from_secs(8)))
        .max_response_header_size(32 * 1024)
        .build()
        .into()
}

// Server-supplied error messages and HTTP diagnostics can reflect credentials.
fn read(
    response: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
    limit: u64,
) -> Result<Vec<u8>> {
    let mut response = response.map_err(|_| {
        anyhow!("AI 서버에 연결하지 못했습니다. 서버 실행 상태와 주소를 확인하세요.")
    })?;
    let status = response.status();
    ensure!(
        status.is_success(),
        "AI 요청이 실패했습니다 (HTTP {}). 모델과 연결 설정을 확인하세요.",
        status.as_u16()
    );
    response
        .body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(|_| anyhow!("{INVALID}"))
}

fn parse(bytes: &[u8]) -> Result<String> {
    let response: Value = serde_json::from_slice(bytes).map_err(|_| anyhow!("{INVALID}"))?;
    let Some([choice]) = response["choices"].as_array().map(Vec::as_slice) else {
        return Err(anyhow!("{INVALID}"));
    };
    let message = &choice["message"];
    ensure!(
        choice["finish_reason"] == "stop"
            && message["role"] == "assistant"
            && message["refusal"].is_null()
            && message["function_call"].is_null()
            && (message["tool_calls"].is_null()
                || message["tool_calls"].as_array().is_some_and(Vec::is_empty)),
        "{INVALID}"
    );
    adapter::parse(
        message["content"]
            .as_str()
            .ok_or_else(|| anyhow!("{INVALID}"))?
            .as_bytes(),
    )
}

#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;
