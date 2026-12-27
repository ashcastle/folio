use crate::{
    ai_tool_definitions_for, parse_ai_response, validate_tool_arguments, AiMode, AiPlan,
    AiToolCall, MAX_AI_RESPONSE_BYTES, MAX_AI_TOOL_CALLS,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub(crate) const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
pub(crate) const TOTAL_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_STREAM_BYTES: usize = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
const MAX_IMAGES_BYTES: usize = 12 * 1024 * 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiProgress {
    pub phase: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub received_bytes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calls: Option<Vec<AiToolCall>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
}
pub(crate) type Progress = Arc<dyn Fn(AiProgress) + Send + Sync>;
// Tauri's Channel is a command argument, not a Deserialize type, so Option<Channel>
// cannot be passed directly. This preserves an optional onProgress IPC contract.
pub(crate) struct OptionalProgress(pub Option<tauri::ipc::Channel<AiProgress>>);
impl<'de, R: tauri::Runtime> tauri::ipc::CommandArg<'de, R> for OptionalProgress {
    fn from_command(
        command: tauri::ipc::CommandItem<'de, R>,
    ) -> Result<Self, tauri::ipc::InvokeError> {
        let name = command.name;
        let key = command.key;
        let webview = command.message.webview();
        let id: Option<tauri::ipc::JavaScriptChannelId> = Deserialize::deserialize(command)
            .map_err(|error| tauri::Error::InvalidArgs(name, key, error))?;
        Ok(Self(id.map(|id| id.channel_on(webview))))
    }
}
pub(crate) fn channel_progress(channel: OptionalProgress) -> Progress {
    let channel = channel.0;
    Arc::new(move |event| {
        if let Some(channel) = &channel {
            let _ = channel.send(event);
        }
    })
}
pub(crate) fn report(
    progress: &Progress,
    phase: &'static str,
    detail: &str,
    bytes: usize,
    calls: Option<Vec<AiToolCall>>,
) {
    progress(AiProgress {
        phase,
        detail: Some(detail.into()),
        received_bytes: Some(bytes),
        calls,
        timeout_ms: Some(IDLE_TIMEOUT.as_millis() as u64),
    });
}
pub(crate) fn report_stage(
    progress: &Progress,
    phase: &'static str,
    detail: &str,
    calls: Option<Vec<AiToolCall>>,
) {
    progress(AiProgress {
        phase,
        detail: Some(detail.into()),
        received_bytes: None,
        calls,
        timeout_ms: Some(IDLE_TIMEOUT.as_millis() as u64),
    });
}

type Jobs = Mutex<HashMap<String, Arc<AtomicBool>>>;
fn jobs() -> &'static Jobs {
    static JOBS: OnceLock<Jobs> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}
fn pending_cancellations() -> &'static Mutex<HashMap<String, Instant>> {
    static IDS: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    IDS.get_or_init(|| Mutex::new(HashMap::new()))
}
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 120
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}
pub(crate) struct Job {
    id: String,
    pub cancel: Arc<AtomicBool>,
}
impl Job {
    pub fn start(id: Option<String>) -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = id.unwrap_or_else(|| format!("native-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
        if !valid_id(&id) {
            return Err("AI 요청 식별자가 올바르지 않습니다.".into());
        }
        let mut jobs = jobs()
            .lock()
            .map_err(|_| "AI 작업을 준비하지 못했습니다.".to_string())?;
        if jobs.contains_key(&id) {
            return Err("같은 AI 요청이 이미 진행 중입니다.".into());
        }
        // Cancellation can arrive before this asynchronous command is polled.
        let cancelled = pending_cancellations()
            .lock()
            .ok()
            .and_then(|mut ids| ids.remove(&id))
            .is_some_and(|at| at.elapsed() < Duration::from_secs(60));
        let cancel = Arc::new(AtomicBool::new(cancelled));
        jobs.insert(id.clone(), cancel.clone());
        Ok(Self { id, cancel })
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut jobs) = jobs().lock() {
            if jobs
                .get(&self.id)
                .is_some_and(|v| Arc::ptr_eq(v, &self.cancel))
            {
                jobs.remove(&self.id);
            }
        }
    }
}
#[tauri::command]
pub(crate) fn cancel_ai_plan(request_id: String) -> bool {
    if !valid_id(&request_id) {
        return false;
    }
    if let Ok(jobs) = jobs().lock() {
        if let Some(cancel) = jobs.get(&request_id) {
            cancel.store(true, Ordering::Release);
            return true;
        }
        if let Ok(mut ids) = pending_cancellations().lock() {
            ids.retain(|_, at| at.elapsed() < Duration::from_secs(60));
            if ids.len() >= 64 {
                if let Some(oldest) = ids
                    .iter()
                    .min_by_key(|(_, at)| **at)
                    .map(|(id, _)| id.clone())
                {
                    ids.remove(&oldest);
                }
            }
            ids.insert(request_id, Instant::now());
        }
    }
    false
}
pub(crate) fn check_wait(
    cancel: &AtomicBool,
    started: Instant,
    last_data: Instant,
    phase: &str,
) -> Result<(), String> {
    check_wait_limits(
        cancel,
        started,
        last_data,
        phase,
        IDLE_TIMEOUT,
        TOTAL_TIMEOUT,
    )
}
fn check_wait_limits(
    cancel: &AtomicBool,
    started: Instant,
    last_data: Instant,
    phase: &str,
    idle: Duration,
    total: Duration,
) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        return Err("AI 요청을 취소했습니다. 생성 중인 제안은 적용하지 않았습니다.".into());
    }
    if started.elapsed() >= total {
        return Err("AI 작업이 전체 제한 시간(10분)을 넘었습니다. 요청 범위를 나누거나 Thinking 단계를 낮춰 다시 시도해 주세요.".into());
    }
    if last_data.elapsed() >= idle {
        return Err(format!("AI {phase} 단계에서 120초 동안 새 응답을 받지 못했습니다. 서버 지연·네트워크 중단 또는 긴 모델 처리일 수 있습니다. 연결 상태와 Thinking 설정을 확인해 주세요."));
    }
    Ok(())
}
pub(crate) async fn wait<F: Future>(
    future: F,
    cancel: &AtomicBool,
    started: Instant,
    last_data: Instant,
    phase: &str,
) -> Result<F::Output, String> {
    let mut future = std::pin::pin!(future);
    loop {
        check_wait(cancel, started, last_data, phase)?;
        if let Ok(result) = tokio::time::timeout(Duration::from_millis(100), future.as_mut()).await
        {
            return Ok(result);
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiImage {
    pub name: String,
    pub mime_type: String,
    pub data: String,
}
pub(crate) struct DecodedImage {
    pub mime: String,
    pub extension: &'static str,
    pub bytes: Vec<u8>,
}
pub(crate) fn decode_images(images: Option<Vec<AiImage>>) -> Result<Vec<DecodedImage>, String> {
    let images = images.unwrap_or_default();
    if images.len() > 4 {
        return Err("이미지는 한 번에 최대 4개까지 첨부할 수 있습니다.".into());
    }
    let mut total = 0;
    let mut result = Vec::new();
    for image in images {
        if image.name.len() > 1024 || image.data.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
            return Err("첨부 이미지는 각각 5 MiB 이하여야 합니다.".into());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&image.data)
            .map_err(|_| "첨부 이미지 데이터가 올바르지 않습니다.".to_string())?;
        total += bytes.len();
        if bytes.len() > MAX_IMAGE_BYTES || total > MAX_IMAGES_BYTES {
            return Err("첨부 이미지는 각각 5 MiB, 전체 12 MiB 이하여야 합니다.".into());
        }
        let extension = match image.mime_type.as_str() {
            "image/png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
            "image/jpeg" if bytes.starts_with(&[0xff, 0xd8, 0xff]) => "jpg",
            "image/webp"
                if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" =>
            {
                "webp"
            }
            _ => return Err(
                "PNG·JPEG·WebP 이미지 파일만 첨부할 수 있습니다. 파일 내용과 형식을 확인해 주세요."
                    .into(),
            ),
        };
        result.push(DecodedImage {
            mime: image.mime_type,
            extension,
            bytes,
        });
    }
    Ok(result)
}
pub(crate) fn image_content(prompt: String, images: &[DecodedImage]) -> Value {
    if images.is_empty() {
        return Value::String(prompt);
    }
    let mut content = vec![json!({"type":"text","text":prompt})];
    for image in images {
        content.push(json!({"type":"image_url","image_url":{"url":format!("data:{};base64,{}",image.mime,base64::engine::general_purpose::STANDARD.encode(&image.bytes))}}));
    }
    json!(content)
}

pub(crate) fn http_error(code: u16) -> String {
    match code {
        401 | 403 => "AI 서버 인증에 실패했습니다. API 키와 모델 접근 권한을 확인해 주세요.".into(),
        402 => "AI 서비스 잔액이 부족합니다. 결제·크레딧 상태를 확인해 주세요.".into(),
        429 => "AI 서버의 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.".into(),
        500..=599 => format!(
            "AI 제공 서버에서 오류가 발생했습니다(HTTP {code}). 잠시 후 다시 시도해 주세요."
        ),
        _ => format!("AI 서버가 요청을 처리하지 못했습니다. HTTP {code}"),
    }
}
#[derive(Default)]
struct StreamCall {
    name: String,
    arguments: String,
}
pub(crate) struct SsePlan {
    pending: Vec<u8>,
    data_lines: Vec<String>,
    calls: BTreeMap<usize, StreamCall>,
    content: String,
    finish: Option<String>,
    done: bool,
    received: usize,
    payload_bytes: usize,
    last_notice: Option<(&'static str, Instant)>,
    emitted: Vec<AiToolCall>,
    mode: AiMode,
}
impl SsePlan {
    pub fn new(mode: AiMode) -> Self {
        Self {
            pending: Vec::new(),
            data_lines: Vec::new(),
            calls: BTreeMap::new(),
            content: String::new(),
            finish: None,
            done: false,
            received: 0,
            payload_bytes: 0,
            last_notice: None,
            emitted: Vec::new(),
            mode,
        }
    }
    // Limit repeated status-only IPC messages. Tool previews and final
    // validation are never coalesced, and timeouts follow the network reads.
    fn notice(&mut self, progress: &Progress, phase: &'static str, detail: &str) {
        let now = Instant::now();
        if self.last_notice.is_some_and(|(last, at)| {
            last == phase && now.duration_since(at) < Duration::from_millis(75)
        }) {
            return;
        }
        self.last_notice = Some((phase, now));
        report(progress, phase, detail, self.received, None);
    }
    pub fn feed(&mut self, mut bytes: &[u8], progress: &Progress) -> Result<(), String> {
        self.received = self.received.saturating_add(bytes.len());
        if self.received > MAX_STREAM_BYTES {
            return Err("AI 스트림 응답이 너무 큽니다. 요청을 나누어 주세요.".into());
        }
        // Scan each input byte once. Retain only a line that crosses chunks,
        // so a multibyte character split at a network boundary stays intact.
        let mut pending = std::mem::take(&mut self.pending);
        while let Some(end) = bytes.iter().position(|b| *b == b'\n') {
            let line = if pending.is_empty() {
                &bytes[..end]
            } else {
                pending.extend_from_slice(&bytes[..end]);
                pending.as_slice()
            };
            let line = std::str::from_utf8(line.strip_suffix(b"\r").unwrap_or(line))
                .map_err(|_| "AI 스트림의 문자 데이터가 손상되었습니다.".to_string())?;
            if line.is_empty() {
                self.flush(progress)?;
            } else if let Some(data) = line.strip_prefix("data:") {
                self.data_lines
                    .push(data.strip_prefix(' ').unwrap_or(data).into());
            }
            // SSE comments are connection keep-alives, never invented model progress.
            else if line.starts_with(':') {
                self.notice(
                    progress,
                    "connected",
                    "AI 연결이 유지되고 있습니다. 다음 응답을 기다립니다.",
                );
            }
            pending.clear();
            bytes = &bytes[end + 1..];
        }
        pending.extend_from_slice(bytes);
        self.pending = pending;
        if self.pending.len() > MAX_AI_RESPONSE_BYTES {
            return Err("AI 스트림 한 항목이 너무 큽니다.".into());
        }
        Ok(())
    }
    fn flush(&mut self, progress: &Progress) -> Result<(), String> {
        if self.data_lines.is_empty() {
            return Ok(());
        }
        let data = if self.data_lines.len() == 1 {
            self.data_lines.pop().unwrap()
        } else {
            let joined = self.data_lines.join("\n");
            self.data_lines.clear();
            joined
        };
        if data == "[DONE]" {
            self.done = true;
            return Ok(());
        }
        if self.done {
            return Err("AI 스트림이 종료된 뒤 추가 데이터를 보냈습니다.".into());
        }
        let event: Value = serde_json::from_str(&data)
            .map_err(|_| "AI 스트림 응답이 올바른 JSON이 아닙니다.".to_string())?;
        if let Some(error) = event.get("error") {
            return Err(error["code"]
                .as_u64()
                .map(|code| http_error(code as u16))
                .unwrap_or_else(|| {
                    "AI 제공 서버가 응답 도중 오류를 보고했습니다. 제안은 적용하지 않았습니다."
                        .into()
                }));
        }
        let Some(choice) = event["choices"].as_array().and_then(|choices| {
            choices
                .iter()
                .find(|v| v["index"].as_u64().unwrap_or(0) == 0)
        }) else {
            return Ok(());
        };
        if let Some(finish) = choice["finish_reason"].as_str() {
            self.finish = Some(finish.into());
        }
        let delta = &choice["delta"];
        let thinking = delta.get("reasoning").is_some()
            || delta.get("reasoning_content").is_some()
            || delta.get("reasoning_details").is_some();
        if let Some(content) = delta["content"].as_str() {
            self.payload_bytes += content.len();
            self.content.push_str(content);
        }
        if let Some(calls) = delta["tool_calls"].as_array() {
            for call in calls {
                let index = call["index"]
                    .as_u64()
                    .filter(|index| *index < MAX_AI_TOOL_CALLS as u64)
                    .ok_or_else(|| "AI 도구 순서가 올바르지 않습니다.".to_string())?
                    as usize;
                if call.get("type").is_some_and(|kind| kind != "function") {
                    return Err("AI가 허용되지 않은 도구 종류를 요청했습니다.".into());
                }
                let name = call["function"]["name"].as_str().unwrap_or_default();
                let arguments = call["function"]["arguments"].as_str().unwrap_or_default();
                // Deltas append to a call. A parsed JSON object can only be
                // followed by JSON whitespace. Freeze a preview once emitted.
                if index < self.emitted.len()
                    && (!name.is_empty()
                        || !arguments
                            .bytes()
                            .all(|byte| matches!(byte, b' ' | b'\t' | b'\n' | b'\r')))
                {
                    return Err(
                        "AI가 이미 전달한 변경안을 다시 수정했습니다. 요청을 다시 시도해 주세요."
                            .into(),
                    );
                }
                self.payload_bytes += name.len() + arguments.len();
                let entry = self.calls.entry(index).or_default();
                entry.name.push_str(name);
                entry.arguments.push_str(arguments);
            }
        }
        if self.payload_bytes > MAX_AI_RESPONSE_BYTES {
            return Err("AI 응답이 너무 큽니다. 요청을 나누어 주세요.".into());
        }
        let previous = self.emitted.len();
        while let Some(call) = self.calls.get(&self.emitted.len()) {
            if !call.arguments.trim_end().ends_with('}') {
                break;
            }
            let Ok(arguments @ Value::Object(_)) = serde_json::from_str(&call.arguments) else {
                break;
            };
            let definitions = ai_tool_definitions_for(self.mode)?;
            let arguments = validate_tool_arguments(&call.name, arguments, definitions)?;
            self.emitted.push(AiToolCall {
                name: call.name.clone(),
                arguments,
            });
        }
        if self.emitted.len() > previous {
            self.last_notice = None;
            report(
                progress,
                "tool",
                "완성된 변경안을 문서와 대조합니다.",
                self.received,
                Some(self.emitted.clone()),
            );
        } else if thinking {
            self.notice(
                progress,
                "thinking",
                "모델의 처리 신호를 받았습니다. 변경 내용을 준비하고 있습니다.",
            );
        } else {
            self.notice(progress, "receiving", "AI 응답을 받고 있습니다.");
        }
        Ok(())
    }
    pub fn finish(mut self, progress: &Progress) -> Result<AiPlan, String> {
        if !self.pending.is_empty() {
            self.feed(b"\n", progress)?;
        }
        self.flush(progress)?;
        if self.finish.is_none() {
            return Err("AI 응답이 완료되기 전에 연결이 종료되었습니다. 생성 중인 제안은 적용하지 않았습니다.".into());
        }
        let tools = self.calls.into_iter().enumerate().map(|(expected,(index,call))| {
            if index != expected { return Err("AI 도구 응답의 일부가 누락되었습니다.".to_string()); }
            Ok(json!({"type":"function","function":{"name":call.name,"arguments":call.arguments}}))
        }).collect::<Result<Vec<_>,String>>()?;
        report(
            progress,
            "validating",
            "받은 변경안 전체를 검증하고 있습니다.",
            self.received,
            None,
        );
        // Revalidate the complete plan with the same parser as non-streaming responses.
        parse_ai_response(
            &json!({"choices":[{"finish_reason":self.finish,"message":{"content":self.content,"tool_calls":tools}}]}),
            self.mode,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn recorder() -> (Progress, Arc<Mutex<Vec<AiProgress>>>) {
        let values = Arc::new(Mutex::new(Vec::new()));
        let copy = values.clone();
        (
            Arc::new(move |value| copy.lock().unwrap().push(value)),
            values,
        )
    }
    #[test]
    fn cancellation_is_scoped_and_cleanup_does_not_cancel_other_jobs() {
        let a = Job::start(Some("test-progress-a".into())).unwrap();
        let b = Job::start(Some("test-progress-b".into())).unwrap();
        assert!(Job::start(Some("test-progress-a".into())).is_err());
        assert!(!cancel_ai_plan("not-an-active-job".into()));
        assert!(cancel_ai_plan("test-progress-a".into()));
        assert!(a.cancel.load(Ordering::Acquire));
        assert!(!b.cancel.load(Ordering::Acquire));
        drop(a);
        assert!(!cancel_ai_plan("test-progress-a".into()));
        assert!(Job::start(Some("test-progress-a".into())).is_ok());
        assert!(!cancel_ai_plan("test-cancel-before-start".into()));
        let late = Job::start(Some("test-cancel-before-start".into())).unwrap();
        assert!(
            check_wait(&late.cancel, Instant::now(), Instant::now(), "연결")
                .unwrap_err()
                .contains("취소")
        );
    }
    #[test]
    fn idle_total_and_cancel_errors_identify_the_stage() {
        let now = Instant::now();
        let flag = AtomicBool::new(false);
        assert!(check_wait_limits(
            &flag,
            now,
            now - Duration::from_secs(2),
            "변경안 수신",
            Duration::from_secs(1),
            Duration::from_secs(10)
        )
        .unwrap_err()
        .contains("변경안 수신"));
        assert!(check_wait_limits(
            &flag,
            now - Duration::from_secs(20),
            now,
            "연결",
            Duration::from_secs(1),
            Duration::from_secs(10)
        )
        .unwrap_err()
        .contains("전체"));
        flag.store(true, Ordering::Release);
        assert!(check_wait(&flag, now, now, "연결")
            .unwrap_err()
            .contains("취소"));
    }
    #[test]
    fn cancellation_interrupts_a_pending_network_future() {
        let cancel = Arc::new(AtomicBool::new(false));
        let copy = cancel.clone();
        let worker = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            copy.store(true, Ordering::Release);
        });
        let now = Instant::now();
        let error = tauri::async_runtime::block_on(wait(
            std::future::pending::<()>(),
            &cancel,
            now,
            now,
            "변경안 수신",
        ))
        .unwrap_err();
        worker.join().unwrap();
        assert!(error.contains("취소"));
        assert!(now.elapsed() < Duration::from_secs(1));
    }
    #[test]
    fn split_sse_utf8_tools_emit_only_complete_validated_prefixes() {
        let (progress, events) = recorder();
        let mut stream = SsePlan::new(AiMode::Document);
        let one = json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"type":"function","function":{"name":"update_paragraph","arguments":"{\"id\":\"block_1\",\"text\":\"안"}}]}}]});
        let two = json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"녕\"}"}}]},"finish_reason":"tool_calls"}]});
        let bytes =
            format!(": keepalive\n\ndata: {one}\n\ndata: {two}\n\ndata: [DONE]\n\n").into_bytes();
        for byte in bytes {
            stream.feed(&[byte], &progress).unwrap();
        }
        let plan = stream.finish(&progress).unwrap();
        assert_eq!(plan.calls[0].arguments["text"], "안녕");
        let events = events.lock().unwrap();
        assert_eq!(
            events.iter().filter(|event| event.calls.is_some()).count(),
            1
        );
        assert!(events.iter().any(|event| event.phase == "connected"));
    }
    fn tool_delta(index: usize, name: &str, arguments: &str) -> String {
        let msg = json!({"choices":[{"delta":{"tool_calls":[{
            "index":index, "function":{"name":name,"arguments":arguments}
        }]}}]});
        format!("data: {msg}\r\n\r\n")
    }

    #[test]
    fn sse_interleaved_tools_and_utf8_are_independent_of_chunk_boundaries() {
        let mut wire = String::from(": keep-alive\r\n\r\n");
        wire += &tool_delta(1, "update_paragraph", r#"{"id":"b","text":"둘"}"#);
        wire += &tool_delta(0, "update_", r#"{"id":"a","text":"한}"#);
        wire += &tool_delta(0, "paragraph", "글\\\"\"}");
        wire += &tool_delta(0, "", "\r\n \t");
        wire += "data: {\"choices\":[{\"delta\":{},\r\ndata: \"finish_reason\":\"tool_calls\"}]}\r\n\r\ndata: [DONE]";
        for width in [1, 2, 3, 19, 85, 256, wire.len()] {
            let (progress, events) = recorder();
            let mut stream = SsePlan::new(AiMode::Document);
            for part in wire.as_bytes().chunks(width) {
                stream.feed(part, &progress).unwrap();
            }
            let plan = stream.finish(&progress).unwrap();
            assert_eq!(plan.calls[0].arguments["text"], "한}글\"");
            assert_eq!(plan.calls[1].arguments["text"], "둘");
            let events = events.lock().unwrap();
            let previews = events
                .iter()
                .filter_map(|event| event.calls.as_ref())
                .collect::<Vec<_>>();
            assert_eq!(previews, [&plan.calls]);
        }
    }

    #[test]
    fn sse_rejects_changes_to_previews_gaps_and_invalid_final_arguments() {
        let (progress, _) = recorder();
        let valid = r#"{"id":"a","text":"수정"}"#;
        for (name, args) in [("unexpected", ""), ("", "{}"), ("", "\u{200b}")] {
            let mut stream = SsePlan::new(AiMode::Document);
            stream
                .feed(
                    tool_delta(0, "update_paragraph", valid).as_bytes(),
                    &progress,
                )
                .unwrap();
            assert!(stream
                .feed(tool_delta(0, name, args).as_bytes(), &progress)
                .is_err());
        }
        for (index, args) in [(1, valid), (0, "{"), (0, "null")] {
            let mut stream = SsePlan::new(AiMode::Document);
            stream
                .feed(
                    tool_delta(index, "update_paragraph", args).as_bytes(),
                    &progress,
                )
                .unwrap();
            stream
                .feed(
                    b"data: {\"choices\":[{\"finish_reason\":\"tool_calls\"}]}\n\n",
                    &progress,
                )
                .unwrap();
            assert!(stream.finish(&progress).is_err());
        }
        let mut stream = SsePlan::new(AiMode::Markdown);
        assert!(stream
            .feed(
                tool_delta(0, "update_paragraph", valid).as_bytes(),
                &progress
            )
            .is_err());
    }

    #[test]
    fn sse_rejects_truncation_provider_errors_and_unknown_tools() {
        let (progress, _) = recorder();
        let mut stream = SsePlan::new(AiMode::Document);
        stream
            .feed(
                b"data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n",
                &progress,
            )
            .unwrap();
        assert!(stream
            .finish(&progress)
            .unwrap_err()
            .contains("완료되기 전"));
        let mut stream = SsePlan::new(AiMode::Document);
        assert!(stream
            .feed(
                b"data: {\"error\":{\"code\":402,\"message\":\"secret\"}}\n\n",
                &progress
            )
            .unwrap_err()
            .contains("잔액"));
        let mut stream = SsePlan::new(AiMode::Document);
        let bad = json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"exec","arguments":"{}"}}]}}]});
        assert!(stream
            .feed(format!("data: {bad}\n\n").as_bytes(), &progress)
            .is_err());
    }
    #[test]
    fn attachments_are_bounded_and_magic_checked_and_names_never_become_paths() {
        let image = AiImage {
            name: "../../secret.png".into(),
            mime_type: "image/png".into(),
            data: base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nfixture"),
        };
        let images = decode_images(Some(vec![image.clone()])).unwrap();
        assert_eq!(images[0].extension, "png");
        let content = image_content("input".into(), &images);
        assert_eq!(content[1]["type"], "image_url");
        assert!(decode_images(Some(vec![image.clone(); 5])).is_err());
        let mut invalid = image;
        invalid.mime_type = "image/jpeg".into();
        assert!(decode_images(Some(vec![invalid])).is_err());
    }
}
