//! API credentials never cross from one completion endpoint to another.
//! The UI keeps an opaque reference. Session secrets live until explicit
//! removal or exit. Saving one in the macOS Keychain always requires opt-in.
use crate::{ai_progress, completion_endpoint};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use zeroize::Zeroizing;

pub(crate) type Secret = Zeroizing<String>;
static SESSIONS: LazyLock<Mutex<HashMap<String, Secret>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
const UNAVAILABLE: &str = "연결 정보를 읽을 수 없습니다. AI 설정에서 다시 연결해 주세요.";
const STORAGE_ERROR: &str = "인증 정보를 보관할 수 없습니다. AI 연결을 확인하세요.";
const LIMIT: usize = 8192;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Location {
    Session,
    Keychain,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct Credential {
    kind: Location,
    id: String,
}

pub(crate) fn random_id() -> Result<String, String> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut bytes[..]).map_err(|_| "인증을 시작할 수 없습니다.")?;
    Ok(URL_SAFE_NO_PAD.encode(&bytes[..]))
}

fn account(endpoint: &Url, credential: &Credential) -> Result<String, String> {
    if credential.id.len() != 43
        || !credential
            .id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(format!(
        "folio.{}.{:x}",
        credential.id,
        Sha256::digest(endpoint.as_str().as_bytes())
    ))
}

pub(crate) fn validate_key(value: &str) -> Result<(), String> {
    if value.len() > LIMIT || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("API 키 형식이 올바르지 않습니다.".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
mod vault {
    use super::*;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };
    const SERVICE: &str = "com.estimate.editor.folio.ai";
    pub fn put(account: &str, key: &str) -> Result<(), String> {
        set_generic_password(SERVICE, account, key.as_bytes())
            .map_err(|_| "키체인에 저장하지 못했습니다. 접근 권한을 확인하세요.".into())
    }
    pub fn get(account: &str) -> Result<Secret, String> {
        let data = Zeroizing::new(get_generic_password(SERVICE, account).map_err(|_| UNAVAILABLE)?);
        let text = std::str::from_utf8(&data).map_err(|_| UNAVAILABLE)?;
        Ok(Zeroizing::new(text.to_owned()))
    }
    pub fn remove(account: &str) -> Result<(), String> {
        match delete_generic_password(SERVICE, account) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == -25300 => Ok(()), // errSecItemNotFound
            Err(_) => Err("키체인에서 지우지 못했습니다. 접근 권한을 확인하세요.".into()),
        }
    }
}
#[cfg(not(target_os = "macos"))]
mod vault {
    use super::*;
    pub fn put(_: &str, _: &str) -> Result<(), String> {
        Err("키체인은 macOS에서 사용할 수 있습니다.".into())
    }
    pub fn get(_: &str) -> Result<Secret, String> {
        Err(UNAVAILABLE.into())
    }
    pub fn remove(_: &str) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }
}

pub(crate) fn hold(endpoint: &Url, key: Secret, persist: bool) -> Result<Credential, String> {
    validate_key(&key)?;
    if key.is_empty() {
        return Err("API 키를 입력하세요.".into());
    }
    let credential = Credential {
        id: random_id()?,
        kind: if persist {
            Location::Keychain
        } else {
            Location::Session
        },
    };
    let name = account(endpoint, &credential)?;
    if persist {
        vault::put(&name, &key)?;
    } else {
        let mut sessions = SESSIONS.lock().map_err(|_| STORAGE_ERROR)?;
        if sessions.len() >= 64 {
            return Err("저장된 연결이 너무 많습니다. 사용하지 않는 연결을 지워 주세요.".into());
        }
        sessions.insert(name, key);
    }
    Ok(credential)
}
fn resolve(
    endpoint: &Url,
    typed: String,
    credential: Option<Credential>,
) -> Result<Secret, String> {
    let typed = Zeroizing::new(typed);
    if let Some(credential) = credential {
        if !typed.is_empty() {
            return Err("사용할 인증 정보를 하나만 선택하세요.".into());
        }
        let name = account(endpoint, &credential)?;
        let value = match credential.kind {
            Location::Session => SESSIONS
                .lock()
                .map_err(|_| UNAVAILABLE)?
                .get(&name)
                .cloned()
                .ok_or(UNAVAILABLE)?,
            Location::Keychain => vault::get(&name)?,
        };
        validate_key(&value)?;
        if value.is_empty() {
            return Err(UNAVAILABLE.into());
        }
        Ok(value)
    } else {
        validate_key(&typed)?;
        Ok(typed)
    }
}
pub(crate) async fn auth(
    endpoint: &Url,
    typed: String,
    credential: Option<Credential>,
) -> Result<Secret, String> {
    let destination = endpoint.clone();
    tauri::async_runtime::spawn_blocking(move || resolve(&destination, typed, credential))
        .await
        .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub(crate) async fn ai_store_credential(
    endpoint: String,
    api_key: String,
    credential: Option<Credential>,
    persist: bool,
) -> Result<Credential, String> {
    let destination = completion_endpoint(&endpoint)?;
    tauri::async_runtime::spawn_blocking(move || {
        let key = resolve(&destination, api_key, credential)?;
        hold(&destination, key, persist)
    })
    .await
    .map_err(|_| STORAGE_ERROR)?
}
#[tauri::command]
pub(crate) async fn ai_forget_credential(
    endpoint: String,
    credential: Credential,
) -> Result<(), String> {
    let name = account(&completion_endpoint(&endpoint)?, &credential)?;
    tauri::async_runtime::spawn_blocking(move || match credential.kind {
        Location::Session => {
            SESSIONS.lock().map_err(|_| UNAVAILABLE)?.remove(&name);
            Ok(())
        }
        Location::Keychain => vault::remove(&name),
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

fn catalog_url(endpoint: &Url) -> Url {
    let mut url = endpoint.clone();
    let base = endpoint
        .path()
        .strip_suffix("/chat/completions")
        .expect("validated completion endpoint");
    url.set_path(&format!("{base}/models"));
    url
}
pub(crate) async fn read_limited(
    mut response: reqwest::Response,
    max: usize,
) -> Result<Zeroizing<Vec<u8>>, String> {
    const TOO_BIG: &str = "AI 서버의 응답이 너무 큽니다.";
    if !response.status().is_success() {
        return Err(ai_progress::http_error(response.status().as_u16()));
    }
    if response.content_length().is_some_and(|n| n > max as u64) {
        return Err(TOO_BIG.into());
    }
    let mut data = Zeroizing::new(Vec::new());
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "서버 응답을 받지 못했습니다.")?
    {
        if chunk.len() > max - data.len() {
            return Err(TOO_BIG.into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}
#[derive(Deserialize)]
struct ModelList {
    data: Vec<ModelId>,
}
#[derive(Deserialize)]
struct ModelId {
    id: String,
}
fn models(data: &[u8]) -> Result<Vec<String>, String> {
    let result: ModelList =
        serde_json::from_slice(data).map_err(|_| "모델 목록 형식이 올바르지 않습니다.")?;
    let mut ids = result
        .data
        .into_iter()
        .map(|m| m.id)
        .filter(|id| !id.trim().is_empty() && id.len() <= 200 && !id.contains(char::is_control))
        .take(5000)
        .collect::<Vec<_>>();
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Err("사용 가능한 모델이 없습니다. 모델 ID를 직접 입력하세요.".into());
    }
    Ok(ids)
}
#[tauri::command]
pub(crate) async fn ai_models(
    endpoint: String,
    api_key: String,
    credential: Option<Credential>,
) -> Result<Vec<String>, String> {
    let endpoint = completion_endpoint(&endpoint)?;
    let key = auth(&endpoint, api_key, credential).await?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(18))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "연결을 준비하지 못했습니다.")?;
    let mut request = client.get(catalog_url(&endpoint));
    if !key.is_empty() {
        request = request.bearer_auth(key.as_str());
    }
    let response = request
        .send()
        .await
        .map_err(|_| "모델 목록을 불러올 수 없습니다. 서버 주소와 연결을 확인하세요.")?;
    let data = read_limited(response, 12 * 1024 * 1024).await?;
    models(&data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn endpoint_and_reference_are_both_required() {
        let endpoint = completion_endpoint("https://example.invalid/api/v1").unwrap();
        let key = random_id().unwrap();
        let handle = hold(&endpoint, Zeroizing::new(key.clone()), false).unwrap();
        assert!(!serde_json::to_string(&handle).unwrap().contains(&key));
        for other in [
            "https://else.invalid/api/v1",
            "https://example.invalid/api/v2",
            "https://example.invalid:9090/api/v1",
        ] {
            assert!(resolve(
                &completion_endpoint(other).unwrap(),
                String::new(),
                Some(handle.clone())
            )
            .is_err());
        }
        assert!(resolve(&endpoint, "other".into(), Some(handle.clone())).is_err());
        assert_eq!(
            *resolve(
                &completion_endpoint("https://example.invalid/api/v1/chat/completions").unwrap(),
                String::new(),
                Some(handle.clone())
            )
            .unwrap(),
            key
        );
        tauri::async_runtime::block_on(ai_forget_credential(endpoint.to_string(), handle.clone()))
            .unwrap();
        assert!(resolve(&endpoint, String::new(), Some(handle)).is_err());
        assert!(validate_key("a\nb").is_err());
    }
    #[test]
    fn model_catalog_handles_many_api_shapes() {
        for (url, expected) in [
            ("http://127.0.0.1:11434", "http://127.0.0.1:11434/v1/models"),
            (
                "https://example.invalid/path/v1/chat/completions/",
                "https://example.invalid/path/v1/models",
            ),
        ] {
            assert_eq!(
                catalog_url(&completion_endpoint(url).unwrap()).as_str(),
                expected
            );
        }
        assert_eq!(
            models(br#"{"data":[{"id":"a"},{"id":""},{"id":"a"},{"id":"qwen:7b"}]}"#).unwrap(),
            &["a", "qwen:7b"]
        );
        assert!(models(b"{}").is_err());
    }
    #[test]
    fn local_model_discovery_sends_neither_auth_nor_document() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0; 4096];
            let n = stream.read(&mut buf).unwrap();
            let request = String::from_utf8_lossy(&buf[..n]).to_lowercase();
            assert!(request.starts_with("get /v1/models http/"));
            assert!(!request.contains("authorization:") && !request.contains("messages"));
            let body = r#"{"data":[{"id":"local-model"}]}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        let ids = tauri::async_runtime::block_on(ai_models(base, String::new(), None)).unwrap();
        server.join().unwrap();
        assert_eq!(ids, ["local-model"]);
    }
}
