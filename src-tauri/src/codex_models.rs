use crate::codex_auth::{command, executable};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

const LIST_ERROR: &str =
    "Codex 모델 목록을 불러오지 못했습니다. 로그인 상태와 CLI 버전을 확인하고 다시 시도하세요.";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReasoningOption {
    pub reasoning_effort: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexModel {
    pub model: String,
    pub display_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub is_default: bool,
    pub default_reasoning_effort: String,
    pub supported_reasoning_efforts: Vec<ReasoningOption>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelPage {
    data: Vec<CodexModel>,
    next_cursor: Option<String>,
}

fn send(writer: &mut impl Write, message: Value) -> Result<(), String> {
    writeln!(writer, "{message}")
        .and_then(|_| writer.flush())
        .map_err(|_| LIST_ERROR.to_string())
}

fn response(reader: &mut impl BufRead, id: u64) -> Result<Value, String> {
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).map_err(|_| LIST_ERROR)? == 0 {
            return Err(LIST_ERROR.into());
        }
        let message: Value = serde_json::from_str(&line).map_err(|_| LIST_ERROR)?;
        if message.get("id").and_then(Value::as_u64) != Some(id) {
            continue;
        }
        // Do not expose process output, upstream errors or account metadata.
        if message.get("error").is_some() {
            return Err(LIST_ERROR.into());
        }
        return message
            .get("result")
            .cloned()
            .ok_or_else(|| LIST_ERROR.into());
    }
}

fn catalog(reader: &mut impl BufRead, writer: &mut impl Write) -> Result<Vec<CodexModel>, String> {
    send(
        writer,
        json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"officer","title":"Folio","version":env!("CARGO_PKG_VERSION")}}}),
    )?;
    response(reader, 1)?;
    send(writer, json!({"method":"initialized","params":{}}))?;
    let mut models = Vec::new();
    let mut cursor: Option<String> = None;
    let mut seen = HashSet::new();
    let mut model_ids = HashSet::new();
    for id in 2..22 {
        send(
            writer,
            json!({"id":id,"method":"model/list","params":{"limit":100,"includeHidden":false,"cursor":cursor}}),
        )?;
        let page: ModelPage =
            serde_json::from_value(response(reader, id)?).map_err(|_| LIST_ERROR)?;
        for model in page.data {
            if model.hidden || !model_ids.insert(model.model.clone()) {
                continue;
            }
            if !safe_identifier(&model.model, 200)
                || model.display_name.len() > 200
                || model.description.len() > 4000
                || !safe_identifier(&model.default_reasoning_effort, 40)
                || model.supported_reasoning_efforts.len() > 32
                || model.supported_reasoning_efforts.iter().any(|effort| {
                    !safe_identifier(&effort.reasoning_effort, 40)
                        || effort.description.len() > 2000
                })
            {
                return Err(LIST_ERROR.into());
            }
            models.push(model);
        }
        if models.len() > 500 {
            return Err(LIST_ERROR.into());
        }
        match page.next_cursor {
            None => {
                return if models.is_empty() {
                    Err("Codex에서 선택할 모델을 찾지 못했습니다. 다시 로그인하거나 CLI를 업데이트해 주세요.".into())
                } else {
                    Ok(models)
                }
            }
            Some(next) if next.len() <= 2000 && seen.insert(next.clone()) => cursor = Some(next),
            _ => return Err(LIST_ERROR.into()),
        }
    }
    Err(LIST_ERROR.into())
}

pub(crate) fn safe_identifier(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:/-".contains(&byte))
}

fn read_process(mut process: Command, timeout: Duration) -> Result<Vec<CodexModel>, String> {
    let mut child = process
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| LIST_ERROR)?;
    let stdout = child.stdout.take().expect("piped stdout");
    let mut stdin = child.stdin.take().expect("piped stdin");
    let (sender, receiver) = mpsc::sync_channel(1);
    let worker = std::thread::spawn(move || {
        // Bound the complete stream, including notifications and all pages.
        let result = catalog(&mut BufReader::new(stdout.take(1024 * 1024)), &mut stdin);
        let _ = sender.send(result);
    });
    let result = receiver
        .recv_timeout(timeout)
        .map_err(|_| "Codex 모델 목록 조회 시간이 초과되었습니다. 다시 시도하세요.".to_string())
        .and_then(|result| result);
    let _ = child.kill();
    let _ = child.wait();
    let _ = worker.join();
    result
}

pub(crate) fn list_models() -> Result<Vec<CodexModel>, String> {
    let executable = executable().ok_or_else(|| "Codex CLI를 먼저 설치해 주세요.".to_string())?;
    let directory = tempfile::tempdir().map_err(|_| LIST_ERROR)?;
    let mut args = vec!["app-server".into(), "--listen".into(), "stdio://".into()];
    for config in [
        "model_provider=\"openai\"",
        "mcp_servers={}",
        "plugins={}",
        "features.apps=false",
        "features.plugins=false",
        "features.hooks=false",
        "features.remote_control=false",
    ] {
        args.extend(["-c".into(), config.into()]);
    }
    // This connection only initializes and lists models; no thread or inference.
    read_process(
        command(&executable, directory.path(), &args),
        Duration::from_secs(20),
    )
}

#[tauri::command]
pub(crate) async fn codex_models() -> Result<Vec<CodexModel>, String> {
    tauri::async_runtime::spawn_blocking(list_models)
        .await
        .map_err(|_| LIST_ERROR.to_string())?
}

pub(crate) fn resolve_effort(
    models: &[CodexModel],
    model: Option<&str>,
    effort: &str,
) -> Result<String, String> {
    let selected = models
        .iter()
        .find(|entry| model.map_or(entry.is_default, |name| entry.model == name))
        .ok_or_else(|| {
            "선택한 Codex 모델을 찾지 못했습니다. AI 설정에서 모델을 다시 선택하세요.".to_string()
        })?;
    if !selected
        .supported_reasoning_efforts
        .iter()
        .any(|option| option.reasoning_effort == effort)
    {
        return Err(
            "선택한 모델에서 지원하지 않는 Thinking 단계입니다. AI 설정에서 다시 선택하세요."
                .into(),
        );
    }
    Ok(selected.model.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn model(name: &str, default: bool) -> Value {
        json!({"model":name,"displayName":name,"isDefault":default,"defaultReasoningEffort":"low","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]})
    }
    #[test]
    fn paginates_filters_hidden_and_ignores_notifications_without_starting_threads() {
        let mut hidden = model("hidden", false);
        hidden["hidden"] = json!(true);
        let replies = format!(
            "{}\n{}\n{}\n{}\n",
            json!({"id":1,"result":{}}),
            json!({"method":"notice"}),
            json!({"id":2,"result":{"data":[model("first",true),hidden],"nextCursor":"next"}}),
            json!({"id":3,"result":{"data":[model("second",false),model("first",true)],"nextCursor":null}})
        );
        let mut requests = Vec::new();
        let models = catalog(&mut replies.as_bytes(), &mut requests).unwrap();
        assert_eq!(
            models.iter().map(|m| m.model.as_str()).collect::<Vec<_>>(),
            ["first", "second"]
        );
        let sent = String::from_utf8(requests).unwrap();
        let calls = sent
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            calls
                .iter()
                .map(|v| v["method"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["initialize", "initialized", "model/list", "model/list"]
        );
        assert_eq!(calls[3]["params"]["cursor"], "next");
        assert_eq!(resolve_effort(&models, None, "high").unwrap(), "first");
        assert!(resolve_effort(&models, Some("second"), "ultra").is_err());
        assert!(resolve_effort(&models, Some("removed"), "high").is_err());
    }
    #[test]
    fn rejects_empty_malformed_error_and_repeated_cursor_responses() {
        for reply in [
            json!({"id":2,"error":{"message":"private upstream data"}}),
            json!({"id":2,"result":{"data":[],"nextCursor":null}}),
            json!({"id":2,"result":{"data":[{}]}}),
        ] {
            let input = format!("{{\"id\":1,\"result\":{{}}}}\n{reply}\n");
            let error = catalog(&mut input.as_bytes(), &mut Vec::new()).unwrap_err();
            assert!(!error.contains("private"));
        }
        let input = format!(
            "{{\"id\":1,\"result\":{{}}}}\n{}\n{}\n",
            json!({"id":2,"result":{"data":[model("first",true)],"nextCursor":"same"}}),
            json!({"id":3,"result":{"data":[],"nextCursor":"same"}})
        );
        assert!(catalog(&mut input.as_bytes(), &mut Vec::new()).is_err());
    }
    #[test]
    #[cfg(unix)]
    fn times_out_and_reaps_catalog_process() {
        let mut process = Command::new("/bin/sleep");
        process.arg("2");
        let start = std::time::Instant::now();
        assert!(read_process(process, Duration::from_millis(50)).is_err());
        assert!(start.elapsed() < Duration::from_secs(1));
    }
    #[test]
    #[ignore = "Read-only live catalog check; requires a locally installed Codex CLI"]
    fn live_model_catalog() {
        let models = list_models().unwrap();
        assert!(models.iter().any(|model| model.is_default));
        assert!(models
            .iter()
            .all(|model| !model.supported_reasoning_efforts.is_empty()));
        println!("{} models retrieved; no inference requested", models.len());
    }
}
