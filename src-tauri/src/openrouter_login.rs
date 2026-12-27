//! System browser + loopback PKCE login. The verifier, authorization code
//! and returned API key stay in this process. No browser token scraping.
use crate::ai_connection::Credential;

#[cfg(target_os = "android")]
#[tauri::command]
pub(crate) async fn ai_openrouter_login(request_id: String) -> Result<Credential, String> {
    let _ = request_id;
    Err("브라우저 로그인은 데스크톱에서 사용할 수 있습니다.".into())
}
#[cfg(target_os = "android")]
#[tauri::command]
pub(crate) fn ai_cancel_login(request_id: String) {
    let _ = request_id;
}

#[cfg(not(target_os = "android"))]
pub(crate) use desktop::*;

#[cfg(not(target_os = "android"))]
mod desktop {
    use super::Credential;
    use crate::{
        ai_connection::{hold, random_id, read_limited, Secret},
        completion_endpoint,
    };
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use reqwest::Url;
    use serde::{Deserialize, Serialize};
    use sha2::{Digest, Sha256};
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc, Mutex,
        },
        time::{Duration, Instant},
    };
    use zeroize::Zeroizing;

    const SERVER: &str = "https://openrouter.ai/api/v1";
    const CANCELLED: &str = "로그인을 취소했습니다.";
    const FAILED: &str = "OpenRouter 로그인에 실패했습니다. 다시 시도해 주세요.";
    static LOGIN: Mutex<Option<(String, Arc<AtomicBool>)>> = Mutex::new(None);

    struct Login(Arc<AtomicBool>);
    impl Login {
        fn start(id: String) -> Result<Self, String> {
            if !(12..=80).contains(&id.len())
                || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                return Err(FAILED.into());
            }
            let mut slot = LOGIN.lock().map_err(|_| FAILED)?;
            if slot.is_some() {
                return Err("이미 로그인을 진행하고 있습니다.".into());
            }
            let flag = Arc::new(AtomicBool::new(false));
            *slot = Some((id, flag.clone()));
            Ok(Self(flag))
        }
        fn check(&self) -> Result<(), String> {
            if self.0.load(Ordering::Acquire) {
                Err(CANCELLED.into())
            } else {
                Ok(())
            }
        }
    }
    impl Drop for Login {
        fn drop(&mut self) {
            self.0.store(true, Ordering::Release);
            if let Ok(mut slot) = LOGIN.lock() {
                if slot
                    .as_ref()
                    .is_some_and(|(_, flag)| Arc::ptr_eq(&self.0, flag))
                {
                    *slot = None;
                }
            }
        }
    }
    #[tauri::command]
    pub(crate) fn ai_cancel_login(request_id: String) {
        if let Ok(slot) = LOGIN.lock() {
            if let Some((id, flag)) = &*slot {
                if *id == request_id {
                    flag.store(true, Ordering::Release);
                }
            }
        }
    }

    fn challenge(verifier: &str) -> String {
        URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
    }
    fn login_url(verifier: &str, callback: &str) -> Result<Url, String> {
        let mut url = Url::parse("https://openrouter.ai/auth").map_err(|_| FAILED)?;
        url.query_pairs_mut()
            .append_pair("callback_url", callback)
            .append_pair("code_challenge", &challenge(verifier))
            .append_pair("code_challenge_method", "S256");
        Ok(url)
    }

    fn browse(url: &Url) -> Result<(), String> {
        use std::process::{Command, Stdio};
        #[cfg(target_os = "macos")]
        let mut cmd = Command::new("/usr/bin/open");
        #[cfg(target_os = "windows")]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            let mut command = Command::new("rundll32.exe");
            command
                .arg("url.dll,FileProtocolHandler")
                .creation_flags(0x0800_0000);
            command
        };
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let mut cmd = Command::new("xdg-open");
        let mut child = cmd
            .arg(url.as_str())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "기본 브라우저를 열 수 없습니다.")?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }

    enum Reply {
        Grant(Secret),
        Declined,
    }
    fn parse(request: &str, host: &str, path: &str) -> Option<Reply> {
        let (headers, _) = request.split_once("\r\n\r\n")?;
        let mut lines = headers.split("\r\n");
        let mut line = lines.next()?.split_whitespace();
        if line.next()? != "GET" {
            return None;
        }
        let uri = line.next()?;
        if !matches!(line.next()?, "HTTP/1.1" | "HTTP/1.0") || line.next().is_some() {
            return None;
        }
        let (actual, query) = uri.split_once('?')?;
        if actual != path {
            return None;
        }
        let mut hosts = lines.filter_map(|s| {
            let (k, v) = s.split_once(':')?;
            k.eq_ignore_ascii_case("host").then_some(v.trim())
        });
        if hosts.next()? != host || hosts.next().is_some() {
            return None;
        }
        let mut grant = None;
        for (k, v) in Url::parse(&format!("http://127.0.0.1/?{query}"))
            .ok()?
            .query_pairs()
        {
            match k.as_ref() {
                "error" => return Some(Reply::Declined),
                "code"
                    if grant.is_none()
                        && (1..=4096).contains(&v.len())
                        && v.bytes().all(|b| b.is_ascii_graphic()) =>
                {
                    grant = Some(Reply::Grant(Zeroizing::new(v.into_owned())));
                }
                "code" => return None,
                _ => (),
            }
        }
        grant
    }

    fn receive(stream: &mut TcpStream, host: &str, path: &str) -> Option<Reply> {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(350)));
        let mut buf = Zeroizing::new([0u8; 12288]);
        let mut n = 0;
        let deadline = Instant::now() + Duration::from_millis(900);
        while n < buf.len() && Instant::now() < deadline {
            let bytes = stream.read(&mut buf[n..]).ok()?;
            if bytes == 0 {
                break;
            }
            n += bytes;
            if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
        }
        let result = parse(std::str::from_utf8(&buf[..n]).ok()?, host, path);
        let (status, body) = match result {
            Some(Reply::Grant(_)) => (
                "200 OK",
                "Folio에서 연결 결과를 확인하세요. 이 창을 닫아도 됩니다.",
            ),
            Some(Reply::Declined) => ("200 OK", "로그인이 취소되었습니다. Folio로 돌아가세요."),
            None => ("404 Not Found", "찾을 수 없습니다."),
        };
        let _=write!(stream,"HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nContent-Length: {}\r\n\r\n{body}",body.len());
        result
    }
    fn authorize(flag: Arc<AtomicBool>, verifier: Secret) -> Result<(Secret, Secret), String> {
        let listener =
            TcpListener::bind("127.0.0.1:0").map_err(|_| "로그인 응답을 받을 수 없습니다.")?;
        listener.set_nonblocking(true).map_err(|_| FAILED)?;
        let host = listener.local_addr().map_err(|_| FAILED)?.to_string();
        let path = format!("/callback/{}", random_id()?);
        let url = login_url(&verifier, &format!("http://{host}{path}"))?;
        if flag.load(Ordering::Acquire) {
            return Err(CANCELLED.into());
        }
        browse(&url)?;
        let deadline = Instant::now() + Duration::from_secs(180);
        while Instant::now() < deadline {
            if flag.load(Ordering::Acquire) {
                return Err(CANCELLED.into());
            }
            match listener.accept() {
                Ok((mut stream, peer)) if peer.ip().is_loopback() => {
                    match receive(&mut stream, &host, &path) {
                        Some(Reply::Grant(code)) => return Ok((verifier, code)),
                        Some(Reply::Declined) => return Err(CANCELLED.into()),
                        None => (),
                    }
                }
                Ok(_) => (),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(60))
                }
                Err(_) => return Err(FAILED.into()),
            }
        }
        Err("로그인 대기 시간이 지났습니다. 다시 연결해 주세요.".into())
    }
    #[derive(Serialize)]
    struct Exchange<'a> {
        code: &'a str,
        code_verifier: &'a str,
        code_challenge_method: &'static str,
    }
    #[derive(Deserialize)]
    struct Response {
        key: String,
    }
    async fn exchange(verifier: Secret, code: Secret) -> Result<Secret, String> {
        let response = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| FAILED)?
            .post("https://openrouter.ai/api/v1/auth/keys")
            .json(&Exchange {
                code: &code,
                code_verifier: &verifier,
                code_challenge_method: "S256",
            })
            .send()
            .await
            .map_err(|_| FAILED)?;
        let bytes = read_limited(response, 64 * 1024).await?;
        let reply: Response = serde_json::from_slice(&bytes).map_err(|_| FAILED)?;
        Ok(Zeroizing::new(reply.key))
    }

    #[tauri::command]
    pub(crate) async fn ai_openrouter_login(request_id: String) -> Result<Credential, String> {
        let login = Login::start(request_id)?;
        let flag = login.0.clone();
        let verifier = Zeroizing::new(random_id()?);
        let (verifier, code) =
            tauri::async_runtime::spawn_blocking(move || authorize(flag, verifier))
                .await
                .map_err(|_| FAILED)??;
        login.check()?;
        let mut pending = std::pin::pin!(exchange(verifier, code));
        let key = loop {
            login.check()?;
            if let Ok(result) = tokio::time::timeout(Duration::from_millis(125), &mut pending).await
            {
                break result?;
            }
        };
        login.check()?;
        hold(&completion_endpoint(SERVER)?, key, false)
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn s256_and_one_time_local_callback() {
            let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
            let callback = "http://127.0.0.1:31313/callback/abc";
            assert_eq!(
                challenge(verifier),
                "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
            );
            let url = login_url(verifier, callback).unwrap();
            assert_eq!(url.host_str(), Some("openrouter.ai"));
            assert!(!url.as_str().contains(verifier));
            assert!(url
                .query_pairs()
                .any(|(k, v)| k == "callback_url" && v == callback));
            let inspect = |s: &str| parse(s, "127.0.0.1:31313", "/callback/abc");
            let valid = "GET /callback/abc?code=approved HTTP/1.1\r\nHost: 127.0.0.1:31313\r\n\r\n";
            assert!(matches!(inspect(valid),Some(Reply::Grant(c)) if *c=="approved"));
            assert!(matches!(
                inspect(&valid.replace("code=approved", "error=denied")),
                Some(Reply::Declined)
            ));
            for invalid in [
                valid.replace("abc", "wrong"),
                valid.replace("GET", "POST"),
                valid.replace("31313", "9999"),
                valid.replace("code=", "code=first&code="),
                valid.replace("approved", "%00"),
                valid.replace("/callback", "//callback"),
            ] {
                assert!(inspect(&invalid).is_none());
            }
        }
        #[test]
        fn only_this_login_can_be_cancelled() {
            let id = "f6be29c70be4c";
            let current = Login::start(id.into()).unwrap();
            assert!(Login::start(id.into()).is_err());
            ai_cancel_login("not-a-match".into());
            current.check().unwrap();
            ai_cancel_login(id.into());
            assert!(current.check().is_err());
            drop(current);
            assert!(Login::start(id.into()).is_ok());
        }
        #[test]
        fn real_loopback_reply_does_not_echo_the_code() {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let t = std::thread::spawn(move || {
                let mut client = TcpStream::connect(addr).unwrap();
                write!(
                    client,
                    "GET /callback/abc?code=test_code HTTP/1.1\r\nHost: {addr}\r\n\r\n"
                )
                .unwrap();
                let mut buf = String::new();
                client.read_to_string(&mut buf).unwrap();
                assert!(
                    buf.starts_with("HTTP/1.1 200")
                        && !buf.contains("test_code")
                        && buf.contains("no-store")
                );
            });
            let (mut stream, _) = listener.accept().unwrap();
            assert!(matches!(
                receive(&mut stream, &addr.to_string(), "/callback/abc"),
                Some(Reply::Grant(_))
            ));
            drop(stream);
            t.join().unwrap();
        }
    }
}
