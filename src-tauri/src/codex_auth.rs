use super::{
    ai_system_prompt, ai_tool_definitions_for, validate_ai_input, validate_tool_arguments, AiMode,
    AiPlan, AiToolCall, MAX_AI_RESPONSE_BYTES, MAX_AI_TOOL_CALLS,
};
use crate::ai_progress::{self, AiImage, Progress};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Default)]
pub(crate) struct CodexState {
    login: Arc<AtomicBool>,
    cancel_login: Arc<AtomicBool>,
    planning: Arc<AtomicBool>,
}
struct BusyGuard(Arc<AtomicBool>);
impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexStatus {
    installed: bool,
    logged_in: bool,
    message: String,
}
pub(super) fn executable() -> Option<PathBuf> {
    let mut paths = vec![
        PathBuf::from("/opt/homebrew/bin/codex"),
        PathBuf::from("/usr/local/bin/codex"),
    ];
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(
            std::env::split_paths(&path)
                .filter(|path| path.is_absolute())
                .map(|path| path.join(if cfg!(windows) { "codex.exe" } else { "codex" })),
        );
    }
    paths.into_iter().find(|path| path.is_file())
}
pub(super) fn command(executable: &Path, cwd: &Path, args: &[String]) -> Command {
    let mut process = Command::new(executable);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Status checks and tasks use pipes. Only an explicit sign-in can
        // open the browser, and none of these operations need a console.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        process.creation_flags(CREATE_NO_WINDOW);
    }
    process
        .args(args)
        .current_dir(cwd)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .stdin(Stdio::null());
    // Reuse the official CLI's login store. Never read/copy its credentials and
    // never let inherited API key variables silently override that login.
    for name in [
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "CODEX_ACCESS_TOKEN",
        "CODEX_THREAD_ID",
    ] {
        process.env_remove(name);
    }
    process
}
fn run(
    mut process: Command,
    input: Option<String>,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<ExitStatus, String> {
    if input.is_some() {
        process.stdin(Stdio::piped());
    }
    let mut child = process
        .spawn()
        .map_err(|_| "Codex CLI를 실행하지 못했습니다. 설치 상태를 확인해 주세요.".to_string())?;
    let writer = input.map(|input| {
        let mut stdin = child.stdin.take().expect("piped stdin");
        std::thread::spawn(move || stdin.write_all(input.as_bytes()))
    });
    let start = Instant::now();
    let result = loop {
        if cancel.load(Ordering::Acquire) || start.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            break Err(if cancel.load(Ordering::Acquire) {
                "Codex 로그인을 취소했습니다."
            } else {
                "Codex 작업 시간이 초과되었습니다. 다시 시도해 주세요."
            }
            .to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("Codex 작업 상태를 확인하지 못했습니다.".to_string());
            }
        }
    };
    if let Some(writer) = writer {
        let _ = writer.join();
    }
    result
}
fn status() -> Result<CodexStatus, String> {
    let Some(executable) = executable() else {
        return Ok(CodexStatus {
            installed: false,
            logged_in: false,
            message: "Codex CLI가 설치되어 있지 않습니다. 공식 Codex CLI를 설치해 주세요.".into(),
        });
    };
    let directory =
        tempfile::tempdir().map_err(|_| "Codex 임시 폴더를 만들지 못했습니다.".to_string())?;
    let success = run(
        command(
            &executable,
            directory.path(),
            &["login".into(), "status".into()],
        ),
        None,
        Duration::from_secs(10),
        &AtomicBool::new(false),
    )?
    .success();
    Ok(CodexStatus {
        installed: true,
        logged_in: success,
        message: if success {
            "Codex CLI에 로그인되어 있습니다. 기존 로그인 정보를 사용합니다."
        } else {
            "Codex에 로그인해 주세요."
        }
        .into(),
    })
}
#[tauri::command]
pub(crate) async fn codex_status() -> Result<CodexStatus, String> {
    tauri::async_runtime::spawn_blocking(status)
        .await
        .map_err(|_| "Codex 로그인 상태를 확인하지 못했습니다.".to_string())?
}
#[tauri::command]
pub(crate) async fn codex_login(
    state: tauri::State<'_, CodexState>,
) -> Result<CodexStatus, String> {
    if state
        .login
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("이미 Codex 로그인 창이 열려 있습니다.".into());
    }
    let guard = BusyGuard(state.login.clone());
    state.cancel_login.store(false, Ordering::Release);
    let cancel = state.cancel_login.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let executable =
            executable().ok_or_else(|| "Codex CLI를 먼저 설치해 주세요.".to_string())?;
        let directory =
            tempfile::tempdir().map_err(|_| "Codex 임시 폴더를 만들지 못했습니다.".to_string())?;
        let result = run(
            command(&executable, directory.path(), &["login".into()]),
            None,
            Duration::from_secs(180),
            &cancel,
        )?;
        if !result.success() {
            return Err("Codex 로그인이 완료되지 않았습니다. 다시 시도해 주세요.".to_string());
        }
        status()
    })
    .await
    .map_err(|_| "Codex 로그인 작업을 완료하지 못했습니다.".to_string())?
}
#[tauri::command]
pub(crate) fn codex_cancel_login(state: tauri::State<'_, CodexState>) {
    state.cancel_login.store(true, Ordering::Release);
}

// These flags deliberately remove external/local tools and inherited plugin
// configuration. Only a schema-constrained proposal is requested over stdin.
fn plan_args(work: &Path, schema: &Path, output: &Path) -> Vec<String> {
    let mut args = vec![
        "exec",
        "--json",
        "--ignore-user-config",
        "--ignore-rules",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "--color",
        "never",
        "--strict-config",
    ]
    .into_iter()
    .map(str::to_string)
    .collect::<Vec<_>>();
    for config in [
        "approval_policy=\"never\"",
        "web_search=\"disabled\"",
        "project_doc_max_bytes=0",
        "mcp_servers={}",
        "plugins={}",
        "features.shell_tool=false",
        "features.unified_exec=false",
        "features.experimental_use_unified_exec_tool=false",
        "experimental_use_unified_exec_tool=false",
        "features.shell_snapshot=false",
        "features.apply_patch_freeform=false",
        "features.apps=false",
        "features.connectors=false",
        "features.plugins=false",
        "features.remote_plugin=false",
        "features.hooks=false",
        "features.codex_hooks=false",
        "features.plugin_hooks=false",
        "features.multi_agent=false",
        "features.multi_agent_v2=false",
        "features.browser_use=false",
        "features.computer_use=false",
        "features.js_repl=false",
        "features.code_mode=false",
        "features.code_mode_host=false",
        "features.view_image=false",
        "features.image_generation=false",
        "features.memory_tool=false",
        "features.memories=false",
        "features.skill_search=false",
        "features.skip_host_skill_discovery=true",
        "features.tool_search=false",
        "features.tool_suggest=false",
        "features.request_permissions=false",
        "features.request_permissions_tool=false",
        "features.remote_control=false",
        "features.workspace_dependencies=false",
        "features.goals=false",
        "features.sleep_tool=false",
        "skills.include_instructions=false",
        "include_apps_instructions=false",
        "shell_environment_policy.inherit=\"none\"",
        "allow_login_shell=false",
    ] {
        args.push("-c".into());
        args.push(config.into());
    }
    args.extend([
        "--cd".into(),
        work.to_string_lossy().into_owned(),
        "--output-schema".into(),
        schema.to_string_lossy().into_owned(),
        "--output-last-message".into(),
        output.to_string_lossy().into_owned(),
        "-".into(),
    ]);
    args
}
fn output_schema(mode: AiMode) -> Result<Value, String> {
    // Structured generation follows property order. The discriminator must come
    // before arguments: add_scope/update_scope share id+name, and choosing the
    // arguments first can constrain the model into the wrong tool variant.
    // serde_json/preserve_order keeps this order in the actual schema file.
    let tools = ai_tool_definitions_for(mode)?;
    let calls = tools.as_array().ok_or_else(|| "AI 도구 설정이 올바르지 않습니다.".to_string())?.iter().map(|tool| {
        let mut params = tool["function"]["parameters"].clone();
        let required = params["required"].as_array().cloned().unwrap_or_default();
        let properties = params["properties"].as_object_mut().expect("checked in tool schema");
        for (name,value) in properties.iter_mut() { if !required.contains(&Value::String(name.clone())) { *value=json!({"anyOf":[value.clone(),{"type":"null"}]}); } }
        params["required"] = json!(properties.keys().collect::<Vec<_>>());
        json!({"type":"object","description":tool["function"]["description"],"properties":{"name":{"type":"string","enum":[tool["function"]["name"]]},"arguments":params},"required":["name","arguments"],"additionalProperties":false})
    }).collect::<Vec<_>>();
    Ok(
        json!({"type":"object","properties":{"calls":{"type":"array","maxItems":MAX_AI_TOOL_CALLS,"items":{"anyOf":calls}},"message":{"type":["string","null"]}},"required":["calls","message"],"additionalProperties":false}),
    )
}
fn parse_plan(bytes: &[u8], mode: AiMode) -> Result<AiPlan, String> {
    if bytes.len() > MAX_AI_RESPONSE_BYTES {
        return Err("Codex 응답이 너무 큽니다.".into());
    }
    let mut value: Value = serde_json::from_slice(bytes)
        .map_err(|_| "Codex 응답이 올바른 JSON이 아닙니다.".to_string())?;
    let object = value
        .as_object()
        .ok_or_else(|| "Codex 제안은 객체여야 합니다.".to_string())?;
    if object
        .keys()
        .any(|key| !["calls", "message"].contains(&key.as_str()))
    {
        return Err("Codex 제안에 허용하지 않은 속성이 있습니다.".into());
    }
    let raw = value
        .get_mut("calls")
        .and_then(Value::as_array_mut)
        .filter(|calls| calls.len() <= MAX_AI_TOOL_CALLS)
        .ok_or_else(|| "Codex 제안은 최대 40개 작업이어야 합니다.".to_string())?;
    let tools = ai_tool_definitions_for(mode)?;
    let mut calls = Vec::with_capacity(raw.len());
    for call in raw {
        let object = call
            .as_object_mut()
            .ok_or_else(|| "Codex 도구 호출이 올바르지 않습니다.".to_string())?;
        if object
            .keys()
            .any(|key| !["name", "arguments"].contains(&key.as_str()))
        {
            return Err("Codex 도구 호출에 허용하지 않은 속성이 있습니다.".into());
        }
        let mut args = object
            .get_mut("arguments")
            .map(Value::take)
            .unwrap_or_default();
        let arguments = args
            .as_object_mut()
            .ok_or_else(|| "Codex 도구 인자는 객체여야 합니다.".to_string())?;
        let name = object
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| "Codex 도구 이름이 없습니다.".to_string())?;
        let spec = tools
            .as_array()
            .and_then(|tools| tools.iter().find(|tool| tool["function"]["name"] == name))
            .ok_or_else(|| "Codex가 허용되지 않은 도구를 요청했습니다.".to_string())?;
        // Structured output makes optional fields nullable. Remove only known,
        // optional nulls; required nulls and unknown fields still fail validation.
        let required = spec["function"]["parameters"]["required"].as_array();
        let properties = &spec["function"]["parameters"]["properties"];
        arguments.retain(|key, value| {
            !value.is_null()
                || properties.get(key).is_none()
                || required.is_some_and(|items| {
                    items.iter().any(|item| item.as_str() == Some(key.as_str()))
                })
        });
        let arguments = validate_tool_arguments(name, args, tools)?;
        calls.push(AiToolCall {
            name: name.to_string(),
            arguments,
        });
    }
    let message = match value.get("message") {
        Some(Value::String(text)) if text.len() <= 16000 => {
            if text.trim().is_empty() {
                None
            } else {
                Some(text.trim().to_string())
            }
        }
        Some(Value::Null) | None => None,
        _ => return Err("Codex 설명이 올바르지 않습니다.".into()),
    };
    if calls.is_empty() && message.is_none() {
        return Err("Codex 편집 제안이 비어 있습니다.".into());
    }
    Ok(AiPlan { calls, message })
}

// Extract only syntactically complete, schema-validated calls from an agent
// message. Partial JSON and reasoning are never surfaced as document changes.
fn complete_prefix(text: &str, mode: AiMode) -> Result<Vec<AiToolCall>, String> {
    if text.len() > MAX_AI_RESPONSE_BYTES {
        return Err("Codex 응답이 너무 큽니다.".into());
    }
    let Some(mut rest) = text.trim_start().strip_prefix('{') else {
        return Ok(Vec::new());
    };
    loop {
        rest = rest.trim_start();
        let mut values = serde_json::Deserializer::from_str(rest).into_iter::<Value>();
        let Some(Ok(Value::String(key))) = values.next() else {
            return Ok(Vec::new());
        };
        rest = &rest[values.byte_offset()..];
        let Some(after_colon) = rest.trim_start().strip_prefix(':') else {
            return Ok(Vec::new());
        };
        rest = after_colon.trim_start();
        if key == "calls" {
            let Some(mut entries) = rest.strip_prefix('[') else {
                return Ok(Vec::new());
            };
            let mut calls = Vec::new();
            loop {
                entries = entries.trim_start();
                if entries.starts_with(']') || entries.is_empty() {
                    break;
                }
                let mut values = serde_json::Deserializer::from_str(entries).into_iter::<Value>();
                let Some(Ok(call)) = values.next() else {
                    break;
                };
                let plan = parse_plan(
                    &serde_json::to_vec(&json!({"calls":[call],"message":null}))
                        .map_err(|_| "Codex 응답을 해석하지 못했습니다.".to_string())?,
                    mode,
                )?;
                calls.extend(plan.calls);
                if calls.len() > MAX_AI_TOOL_CALLS {
                    return Err("Codex 제안은 최대 40개 작업이어야 합니다.".into());
                }
                entries = entries[values.byte_offset()..].trim_start();
                if let Some(tail) = entries.strip_prefix(',') {
                    entries = tail;
                } else {
                    break;
                }
            }
            return Ok(calls);
        }
        // A complete earlier message field may precede the calls array.
        let mut values = serde_json::Deserializer::from_str(rest).into_iter::<Value>();
        let Some(Ok(_)) = values.next() else {
            return Ok(Vec::new());
        };
        rest = rest[values.byte_offset()..].trim_start();
        let Some(tail) = rest.strip_prefix(',') else {
            return Ok(Vec::new());
        };
        rest = tail;
    }
}

#[derive(Default)]
struct CodexEvents {
    pending: Vec<u8>,
    received: usize,
    emitted: Vec<AiToolCall>,
}
impl CodexEvents {
    fn feed(&mut self, bytes: &[u8], mode: AiMode, progress: &Progress) -> Result<(), String> {
        self.received = self.received.saturating_add(bytes.len());
        if self.received > 8 * 1024 * 1024 {
            return Err("Codex 진행 응답이 너무 큽니다.".into());
        }
        self.pending.extend_from_slice(bytes);
        while let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') {
            let line = self.pending.drain(..=end).collect::<Vec<_>>();
            if line.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            let event: Value = serde_json::from_slice(&line).map_err(|_| {
                "Codex 진행 응답 형식이 올바르지 않습니다. CLI 버전을 확인해 주세요.".to_string()
            })?;
            match event["type"].as_str().unwrap_or("") {
                "thread.started" => ai_progress::report(
                    progress,
                    "connected",
                    "Codex 작업이 시작되었습니다. 문서 요청을 전달했습니다.",
                    self.received,
                    None,
                ),
                "turn.started" => ai_progress::report(
                    progress,
                    "thinking",
                    "Codex가 요청을 처리하고 있습니다. 완성된 변경안이 전달되면 표시합니다.",
                    self.received,
                    None,
                ),
                "item.started" | "item.updated" | "item.completed" => {
                    let item = &event["item"];
                    match item["type"].as_str().unwrap_or("") {
                        "reasoning" => ai_progress::report(
                            progress,
                            "thinking",
                            "Codex의 처리 신호를 받았습니다. 변경 내용을 준비하고 있습니다.",
                            self.received,
                            None,
                        ),
                        "agent_message" => {
                            ai_progress::report(
                                progress,
                                "receiving",
                                "Codex 변경안을 받고 있습니다.",
                                self.received,
                                None,
                            );
                            if let Some(text) = item["text"].as_str() {
                                let calls = complete_prefix(text, mode)?;
                                if calls.len() < self.emitted.len()
                                    || !calls.starts_with(&self.emitted)
                                {
                                    return Err("Codex가 이미 전달한 변경안을 다시 수정했습니다. 다시 시도해 주세요.".into());
                                }
                                if calls.len() > self.emitted.len() {
                                    self.emitted = calls;
                                    ai_progress::report(
                                        progress,
                                        "tool",
                                        "완성된 변경안을 문서와 대조합니다.",
                                        self.received,
                                        Some(self.emitted.clone()),
                                    );
                                }
                            }
                        }
                        _ => {} // Never expose a tool payload, raw reasoning or credentials.
                    }
                }
                "error" | "turn.failed" => {
                    let error = event["error"]["message"]
                        .as_str()
                        .or_else(|| event["message"].as_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    return Err(if error.contains("401") || error.contains("unauthorized") || error.contains("authentication") { "Codex 인증이 만료되었거나 로그인 권한이 없습니다. 다시 로그인해 주세요." }
                    else if error.contains("429") || error.contains("rate limit") || error.contains("usage limit") { "Codex 사용 한도에 도달했습니다. 한도 재설정 후 다시 시도해 주세요." }
                    else if error.contains("timeout") || error.contains("timed out") { "Codex 제공 서버가 응답 대기 시간을 초과했습니다. 요청을 나누거나 Thinking 단계를 낮춰 다시 시도해 주세요." }
                    else { "Codex 서버가 요청을 완료하지 못했습니다. 로그인·네트워크 상태를 확인하고 다시 시도해 주세요." }.into());
                }
                _ => {}
            }
        }
        if self.pending.len() > MAX_AI_RESPONSE_BYTES * 2 {
            return Err("Codex 진행 항목이 너무 큽니다.".into());
        }
        Ok(())
    }
}

fn run_plan(
    mut process: Command,
    input: String,
    cancel: &AtomicBool,
    mode: AiMode,
    progress: &Progress,
    idle: Duration,
    total: Duration,
) -> Result<ExitStatus, String> {
    process
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = process
        .spawn()
        .map_err(|_| "Codex CLI를 실행하지 못했습니다. 설치 상태를 확인해 주세요.".to_string())?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let writer = std::thread::spawn(move || stdin.write_all(input.as_bytes()));
    let mut stdout = child.stdout.take().expect("piped stdout");
    let (tx, rx) = std::sync::mpsc::sync_channel(8);
    let reader = std::thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        loop {
            let result = stdout
                .read(&mut buffer)
                .map(|count| buffer[..count].to_vec())
                .map_err(|_| ());
            let finished = result.as_ref().map_or(true, |bytes| bytes.is_empty());
            if tx.send(result).is_err() || finished {
                break;
            }
        }
    });
    let started = Instant::now();
    let mut last_data = started;
    let mut events = CodexEvents::default();
    let mut eof = false;
    let result = (|| {
        loop {
            // Keep the same stage-specific error policy as the network transport.
            if cancel.load(Ordering::Acquire) {
                return Err("AI 요청을 취소했습니다. 생성 중인 제안은 적용하지 않았습니다.".into());
            }
            if started.elapsed() >= total {
                return Err("Codex 작업이 전체 제한 시간(10분)을 넘었습니다. 요청을 나누거나 Thinking 단계를 낮춰 주세요.".into());
            }
            if last_data.elapsed() >= idle {
                return Err("Codex 변경안 대기 중 120초 동안 새 진행 신호를 받지 못했습니다. CLI가 중간 응답을 제공하지 않는 모델이거나 서버·네트워크 지연일 수 있습니다. Thinking 단계를 낮추거나 요청을 나누어 주세요.".into());
            }
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(Ok(bytes)) if bytes.is_empty() => eof = true,
                Ok(Ok(bytes)) => {
                    last_data = Instant::now();
                    events.feed(&bytes, mode, progress)?;
                }
                Ok(Err(())) => return Err("Codex 진행 응답을 읽지 못했습니다.".into()),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => eof = true,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            }
            if eof {
                if !events.pending.is_empty() {
                    events.feed(b"\n", mode, progress)?;
                }
                match child.try_wait() {
                    Ok(Some(status)) => return Ok(status),
                    Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                    Err(_) => return Err("Codex 작업 상태를 확인하지 못했습니다.".into()),
                }
            }
        }
    })();
    if result.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    drop(rx);
    let _ = reader.join();
    let _ = writer.join();
    result
}
#[tauri::command]
// Keep named Tauri IPC arguments compatible with the browser transport.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn codex_plan(
    state: tauri::State<'_, CodexState>,
    instruction: String,
    context: String,
    mode: Option<AiMode>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    request_id: Option<String>,
    on_progress: ai_progress::OptionalProgress,
    images: Option<Vec<AiImage>>,
) -> Result<AiPlan, String> {
    let mode = mode.unwrap_or_default();
    let model = model
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if model.as_ref().is_some_and(|value| {
        value.len() > 200
            || !value.as_bytes()[0].is_ascii_alphanumeric()
            || !value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._:/-".contains(&byte))
    }) {
        return Err("Codex 모델 이름은 영문·숫자와 . _ : / - 기호로 입력하세요.".into());
    }
    let reasoning_effort = reasoning_effort
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if reasoning_effort
        .as_ref()
        .is_some_and(|value| !crate::codex_models::safe_identifier(value, 40))
    {
        return Err("Thinking 단계가 올바르지 않습니다.".into());
    }
    let context = validate_ai_input(&instruction, &context)?;
    let images = ai_progress::decode_images(images)?;
    let job = ai_progress::Job::start(request_id)?;
    let progress = ai_progress::channel_progress(on_progress);
    ai_progress::report(
        &progress,
        "connecting",
        "Codex CLI와 선택한 모델을 준비하고 있습니다.",
        0,
        None,
    );
    if state
        .planning
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("Codex가 이전 제안을 준비하고 있습니다.".into());
    }
    let guard = BusyGuard(state.planning.clone());
    tauri::async_runtime::spawn_blocking(move||{
        let _guard=guard;
        let _job=job;
        let executable=executable().ok_or_else(||"Codex CLI를 먼저 설치해 주세요.".to_string())?;
        let directory=tempfile::tempdir().map_err(|_|"Codex 임시 폴더를 만들지 못했습니다.".to_string())?;
        let work=directory.path().join("work");fs::create_dir(&work).map_err(|_|"Codex 임시 작업 폴더를 만들지 못했습니다.".to_string())?;
        let schema=directory.path().join("response-schema.json"); let output=directory.path().join("response.json");
        fs::write(&schema,serde_json::to_vec(&output_schema(mode)?).map_err(|_|"AI 스키마를 준비하지 못했습니다.".to_string())?).map_err(|_|"AI 스키마를 저장하지 못했습니다.".to_string())?;
        let prompt=format!("{}\nYou are a tool-plan generator only. Do not invoke any tools, inspect files, execute code or access external services. Return only the requested JSON schema. Optional arguments must be null when unused.\n{}",ai_system_prompt(mode),json!({"instruction":instruction,mode.key():context}));
        let mut args=plan_args(&work,&schema,&output);
        let model = if let Some(effort) = reasoning_effort.as_deref() {
            Some(crate::codex_models::resolve_effort(&crate::codex_models::list_models()?, model.as_deref(), effort)?)
        } else { model };
        add_model_options(&mut args, model.as_deref(), reasoning_effort.as_deref());
        for (index,image) in images.iter().enumerate() {
            let path=directory.path().join(format!("attachment-{}.{}",index+1,image.extension));
            fs::write(&path,&image.bytes).map_err(|_|"Codex 첨부 이미지를 준비하지 못했습니다.".to_string())?;
            let end=args.len()-1; args.splice(end..end,["--image".into(),path.to_string_lossy().into_owned()]);
        }
        ai_progress::check_wait(&_job.cancel,Instant::now(),Instant::now(),"요청 준비")?;
        let result=run_plan(command(&executable,&work,&args),prompt,&_job.cancel,mode,&progress,ai_progress::IDLE_TIMEOUT,ai_progress::TOTAL_TIMEOUT)?;
        if !result.success(){return Err("Codex 제안을 받지 못했습니다. 로그인과 최신 CLI 설치 상태를 확인해 주세요.".into());}
        if fs::metadata(&output).map_err(|_|"Codex 제안 파일이 없습니다.".to_string())?.len()>MAX_AI_RESPONSE_BYTES as u64 {return Err("Codex 응답이 너무 큽니다.".into());}
        ai_progress::check_wait(&_job.cancel,Instant::now(),Instant::now(),"변경안 검증")?;
        ai_progress::report_stage(&progress,"validating","Codex 변경안 전체를 검증하고 있습니다.",None);
        let plan=parse_plan(&fs::read(&output).map_err(|_|"Codex 제안을 읽지 못했습니다.".to_string())?,mode)?;
        if !plan.calls.is_empty(){ ai_progress::report_stage(&progress,"tool","완성된 변경안을 문서와 대조합니다.",Some(plan.calls.clone())); }
        Ok(plan)
    }).await.map_err(|_|"Codex 제안 작업을 완료하지 못했습니다.".to_string())?
}

fn add_model_options(args: &mut Vec<String>, model: Option<&str>, effort: Option<&str>) {
    if let Some(model) = model {
        let end = args.len() - 1;
        args.splice(end..end, ["--model".into(), model.into()]);
    }
    if let Some(effort) = effort {
        let end = args.len() - 1;
        args.splice(
            end..end,
            [
                "-c".into(),
                format!("model_reasoning_effort={}", json!(effort)),
            ],
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_json_extracts_only_completed_tools_and_ignores_message_lookalikes() {
        let prefix = r#"{"calls":[{"name":"update_paragraph","arguments":{"id":"block_1","text":"new"}},{"name":"insert_paragraph","arguments":{"id":"next","text":"incom"#;
        let calls = complete_prefix(prefix, AiMode::Document).unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].arguments["text"], "new");
        let preceding_message = r#"{"message":"a string about \"calls\": []","calls":[{"name":"update_paragraph","arguments":{"id":"block_1","text":"new"}}]}"#;
        assert_eq!(
            complete_prefix(preceding_message, AiMode::Document)
                .unwrap()
                .len(),
            1
        );
        assert!(complete_prefix(
            r#"{"calls":[{"name":"exec","arguments":{}}]}"#,
            AiMode::Document
        )
        .is_err());
    }
    #[test]
    fn codex_events_report_real_activity_without_reasoning_or_raw_errors() {
        let values = Arc::new(std::sync::Mutex::new(Vec::new()));
        let copy = values.clone();
        let progress: Progress = Arc::new(move |value| copy.lock().unwrap().push(value));
        let mut events = CodexEvents::default();
        events.feed(b"{\"type\":\"thread.started\"}\n{\"type\":\"turn.started\"}\n{\"type\":\"item.updated\",\"item\":{\"type\":\"reasoning\",\"text\":\"private reasoning\"}}\n",AiMode::Document,&progress).unwrap();
        let event = json!({"type":"item.completed","item":{"type":"agent_message","text":"{\"calls\":[{\"name\":\"update_paragraph\",\"arguments\":{\"id\":\"block_1\",\"text\":\"new\"}}],\"message\":null}"}});
        for byte in format!("{event}\n").bytes() {
            events.feed(&[byte], AiMode::Document, &progress).unwrap();
        }
        let values = values.lock().unwrap();
        assert!(values.iter().any(|value| value.phase == "connected"));
        assert!(values.iter().any(|value| value.phase == "thinking"));
        assert_eq!(
            values.iter().filter(|value| value.calls.is_some()).count(),
            1
        );
        assert!(!serde_json::to_string(&*values)
            .unwrap()
            .contains("private reasoning"));
        drop(values);
        let error = events
            .feed(
                b"{\"type\":\"turn.failed\",\"error\":{\"message\":\"429 secret-token\"}}\n",
                AiMode::Document,
                &progress,
            )
            .unwrap_err();
        assert!(error.contains("한도"));
        assert!(!error.contains("secret"));
    }
    #[cfg(unix)]
    #[test]
    fn streamed_process_reaps_child_on_idle_timeout_and_request_cancel() {
        let progress: Progress = Arc::new(|_| {});
        let mut process = Command::new("/bin/sleep");
        process.arg("2");
        let start = Instant::now();
        assert!(run_plan(
            process,
            String::new(),
            &AtomicBool::new(false),
            AiMode::Document,
            &progress,
            Duration::from_millis(60),
            Duration::from_secs(2)
        )
        .unwrap_err()
        .contains("120초"));
        assert!(start.elapsed() < Duration::from_secs(1));
        let mut process = Command::new("/bin/sleep");
        process.arg("2");
        assert!(run_plan(
            process,
            String::new(),
            &AtomicBool::new(true),
            AiMode::Document,
            &progress,
            Duration::from_secs(2),
            Duration::from_secs(2)
        )
        .unwrap_err()
        .contains("취소"));
        let mut process = Command::new("/bin/sh");
        process.args([
            "-c",
            "printf '%s\\n' '{\"type\":\"thread.started\"}' '{\"type\":\"turn.completed\"}'",
        ]);
        assert!(run_plan(
            process,
            String::new(),
            &AtomicBool::new(false),
            AiMode::Document,
            &progress,
            Duration::from_secs(2),
            Duration::from_secs(2)
        )
        .unwrap()
        .success());
    }
    #[test]
    fn selected_model_and_effort_reach_cli_without_changing_default_when_unset() {
        let mut args = vec!["exec".into(), "-".into()];
        add_model_options(&mut args, None, None);
        assert_eq!(args, ["exec", "-"]);
        add_model_options(&mut args, Some("chosen-model"), Some("high"));
        assert_eq!(
            args,
            [
                "exec",
                "--model",
                "chosen-model",
                "-c",
                "model_reasoning_effort=\"high\"",
                "-"
            ]
        );
    }
    #[test]
    fn cli_plan_disables_tools_and_never_embeds_document_or_secrets_in_argv() {
        let args = plan_args(
            Path::new("/temporary/work"),
            Path::new("/temporary/schema"),
            Path::new("/temporary/output"),
        );
        for flag in [
            "--ignore-user-config",
            "--ignore-rules",
            "--ephemeral",
            "read-only",
            "features.shell_tool=false",
            "features.unified_exec=false",
            "mcp_servers={}",
            "features.plugins=false",
            "features.hooks=false",
            "features.apps=false",
            "web_search=\"disabled\"",
            "features.skip_host_skill_discovery=true",
        ] {
            assert!(args.contains(&flag.to_string()), "{flag}");
        }
        assert_eq!(args.last().unwrap(), "-");
        assert!(!args
            .iter()
            .any(|value| value.contains("dangerously") || value.contains("auth.json")));
    }
    #[test]
    fn schemas_and_parser_allow_only_the_selected_modes_tools() {
        for mode in [
            AiMode::Document,
            AiMode::Spreadsheet,
            AiMode::Hwp,
            AiMode::Markdown,
        ] {
            let schema = output_schema(mode).unwrap();
            assert_eq!(schema["additionalProperties"], false);
            assert_eq!(schema["properties"]["calls"]["maxItems"], 40);
            let tools = ai_tool_definitions_for(mode).unwrap();
            for (shape, tool) in schema["properties"]["calls"]["items"]["anyOf"]
                .as_array()
                .unwrap()
                .iter()
                .zip(tools.as_array().unwrap())
            {
                assert_eq!(shape["description"], tool["function"]["description"]);
                assert!(!shape["description"].as_str().unwrap().is_empty());
                assert_eq!(
                    shape["properties"]
                        .as_object()
                        .unwrap()
                        .keys()
                        .map(String::as_str)
                        .collect::<Vec<_>>(),
                    ["name", "arguments"]
                );
            }
        }
        let valid=br#"{"calls":[{"name":"insert_paragraph","arguments":{"id":"new_1","text":"Hello","afterId":null,"level":null}}],"message":null}"#;
        let hwp=br#"{"calls":[{"name":"hwp_replace_paragraph","arguments":{"id":"p0","text":"Updated"}}],"message":null}"#;
        assert!(parse_plan(hwp, AiMode::Hwp).is_ok());
        assert!(parse_plan(hwp, AiMode::Document).is_err());
        assert!(parse_plan(valid, AiMode::Hwp).is_err());
        let parsed = parse_plan(valid, AiMode::Document).unwrap();
        assert_eq!(parsed.calls[0].arguments.len(), 2);
        assert!(parse_plan(valid, AiMode::Spreadsheet).is_err());
        for bad in [br#"{"calls":[{"name":"run_shell","arguments":{}}],"message":null}"#.as_slice(),br#"{"calls":[{"name":"update_paragraph","arguments":{"id":"block_1","text":null}}],"message":null}"#,br#"{"calls":[{"name":"update_paragraph","arguments":{"id":"block_1","text":"ok","extra":null}}],"message":null}"#,br#"{"calls":[],"message":null}"#]{assert!(parse_plan(bad,AiMode::Document).is_err());}
    }
    #[test]
    #[ignore = "Manual Codex Markdown inference with synthetic selected text only"]
    fn live_synthetic_markdown_selection_plan() {
        let executable = executable().expect("Codex CLI installed");
        let directory = tempfile::tempdir().unwrap();
        let work = directory.path().join("work");
        fs::create_dir(&work).unwrap();
        let schema = directory.path().join("schema.json");
        let output = directory.path().join("response.json");
        fs::write(
            &schema,
            serde_json::to_vec(&output_schema(AiMode::Markdown).unwrap()).unwrap(),
        )
        .unwrap();
        let context = json!({"format":"markdown","offsetUnit":"UTF-16","scope":{"from":10,"to":25},"text":"이 문장은 수정됬습니다."});
        let prompt=format!("{}\nYou are a tool-plan generator only. Do not invoke tools, inspect files, execute code or access external services. Return the requested JSON schema. Optional arguments must be null when unused.\n{}",ai_system_prompt(AiMode::Markdown),json!({"instruction":"맞춤법만 고쳐 줘. 수정됬습니다를 수정됐습니다로 바꿔 줘. from/to는 생략하고 고유한 expected로 지정해.","markdown":context}));
        let result = run(
            command(&executable, &work, &plan_args(&work, &schema, &output)),
            Some(prompt),
            Duration::from_secs(180),
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(
            result.success(),
            "Codex inference did not finish; process logs are withheld"
        );
        let plan = parse_plan(&fs::read(output).unwrap(), AiMode::Markdown).unwrap();
        assert_eq!(plan.calls.len(), 1);
        let call = &plan.calls[0];
        assert_eq!(call.name, "replace_markdown");
        let expected = call.arguments["expected"].as_str().unwrap();
        let replacement = call.arguments["text"].as_str().unwrap();
        assert!("이 문장은 수정됬습니다.".contains(expected));
        assert!(!expected.is_empty());
        assert!(replacement.contains("수정됐습니다"));
        println!(
            "SYNTHETIC_MARKDOWN_PLAN {}",
            serde_json::to_string(&plan).unwrap()
        );
    }
    #[test]
    #[ignore = "Requires explicit authorization for one real Codex inference with synthetic data"]
    fn live_synthetic_document_plan() {
        let executable = executable().expect("Codex CLI installed");
        let directory = tempfile::tempdir().unwrap();
        let work = directory.path().join("work");
        fs::create_dir(&work).unwrap();
        let schema = directory.path().join("response-schema.json");
        let output = directory.path().join("response.json");
        fs::write(
            &schema,
            serde_json::to_vec(&output_schema(AiMode::Document).unwrap()).unwrap(),
        )
        .unwrap();
        let prompt = format!(
            "{}\nDo not invoke any tools. Return the schema only.\n{}",
            ai_system_prompt(AiMode::Document),
            json!({"instruction":"첫 문단을 'Officer 연결 확인'으로 변경해 주세요.","document":{"blocks":[{"id":"block_1","type":"paragraph","text":"","editable":true}]}})
        );
        let result = run(
            command(&executable, &work, &plan_args(&work, &schema, &output)),
            Some(prompt),
            Duration::from_secs(120),
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(result.success(),"Codex CLI exited without a successful response; no credentials or process logs are displayed");
        let plan = parse_plan(&fs::read(output).unwrap(), AiMode::Document).unwrap();
        assert_eq!(plan.calls.len(), 1);
        assert_eq!(plan.calls[0].name, "update_paragraph");
        assert_eq!(plan.calls[0].arguments.get("id"), Some(&json!("block_1")));
        assert_eq!(
            plan.calls[0].arguments.get("text"),
            Some(&json!("Officer 연결 확인"))
        );
    }
    #[cfg(unix)]
    #[test]
    fn process_timeout_and_cancellation_stop_only_owned_child() {
        // A test helper process, never the real Codex executable or account.
        let mut process = Command::new("/bin/sleep");
        process.arg("2");
        let start = Instant::now();
        assert!(run(
            process,
            None,
            Duration::from_millis(50),
            &AtomicBool::new(false)
        )
        .is_err());
        assert!(start.elapsed() < Duration::from_secs(1));
        let mut process = Command::new("/bin/sleep");
        process.arg("2");
        assert!(run(
            process,
            None,
            Duration::from_secs(2),
            &AtomicBool::new(true)
        )
        .unwrap_err()
        .contains("취소"));
    }
}
