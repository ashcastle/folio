//! Linux and Windows use the system browser for the remaining WASM panels.
//! The listener is lazy, loopback-only and read-only. It never serves the source
//! tree or exposes local paths. A picked input is granted once, by random id.
use crate::{legacy, tools};
use anyhow::{Context, Result, anyhow, ensure};
use gpui::AppContext;
use percent_encoding::percent_decode_str;
use std::{
    collections::HashMap,
    fs::File,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tiny_http::{Header, Method, Request, Response, Server};
use uuid::Uuid;

#[path = "../../engines/studio/reader.rs"]
mod reader;
pub(crate) use reader::digest as sha256_hex;

enum Input {
    Path(PathBuf),
    // Never reopen a legacy document after checking it. A replacement could
    // contain active content that was absent when the user selected it.
    Word(legacy::WordSnapshot),
}

type Grants = Arc<Mutex<HashMap<String, (Instant, Input)>>>;
const GRANT_TTL: Duration = Duration::from_secs(60);
const MAX_INPUT: u64 = 512 * 1024 * 1024;
const MAX_PENDING_WORD_BYTES: usize = 2 * crate::MAX_DOCUMENT_BYTES;

fn check_word_budget(pending: usize, incoming: usize) -> Result<()> {
    ensure!(
        incoming <= crate::MAX_DOCUMENT_BYTES && pending <= MAX_PENDING_WORD_BYTES - incoming,
        "먼저 선택한 문서가 열리면 다시 시도하세요."
    );
    Ok(())
}

struct LocalTools {
    host: String,
    grants: Grants,
}

fn asset(root: &Path, path: &str) -> Option<PathBuf> {
    let path = percent_decode_str(path.strip_prefix('/')?)
        .decode_utf8()
        .ok()?;
    if path.contains(['\\', ':', '\0'])
        || path.starts_with('/')
        || Path::new(path.as_ref())
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return None;
    }
    let file = root
        .join(if path.is_empty() {
            "index.html"
        } else {
            path.as_ref()
        })
        .canonicalize()
        .ok()?;
    (file.starts_with(root) && file.is_file()).then_some(file)
}

fn module_response(
    directory: &Path,
    id: &str,
    validators: &[Header],
) -> Option<tiny_http::ResponseBox> {
    // Only immutable engine code is cacheable. Scope the validator to this
    // process, since another application could reuse the loopback port later.
    static SESSION: OnceLock<Uuid> = OnceLock::new();
    let file = reader::pack(id).ok()?;
    let path = directory.join(file);
    let sha = reader::metadata()["adapted"][id]["wasm"].as_str()?;
    let tag = format!("\"{}-{sha}\"", SESSION.get_or_init(Uuid::new_v4));
    let response = if validators
        .iter()
        .any(|header| header.field.equiv("If-None-Match") && header.value.as_str() == tag)
    {
        // Always check the installed pack. A damaged or replaced file cannot
        // use the browser cache to bypass the length and SHA-256 checks.
        reader::verified_pack(&path, id, file).ok()?;
        Response::empty(304).boxed()
    } else {
        let (size, input) = reader::verified_pack(&path, id, file)
            .ok()?
            .into_reader()
            .ok()?;
        Response::new(
            tiny_http::StatusCode(200),
            Vec::new(),
            input,
            Some(size),
            None,
        )
        .with_chunked_threshold(usize::MAX)
    };
    Some(
        response
            .with_header(Header::from_bytes("ETag", tag).unwrap())
            .with_header(Header::from_bytes("Content-Type", "application/wasm").unwrap())
            .with_header(
                Header::from_bytes("Cache-Control", "private, no-cache, must-revalidate").unwrap(),
            ),
    )
}

fn file_response(target: Input, picked: bool) -> Option<tiny_http::ResponseBox> {
    let binary = "application/octet-stream";
    let (response, kind) = match target {
        Input::Word(snapshot) => (Response::from_data(snapshot.into_bytes()).boxed(), binary),
        Input::Path(file) => {
            if file.canonicalize().ok()? != file {
                return None;
            }
            let input = File::open(&file).ok()?;
            let meta = input.metadata().ok()?;
            if !meta.is_file() || (picked && meta.len() > MAX_INPUT) {
                return None;
            }
            let kind = if picked {
                binary
            } else {
                mime_guess::from_path(file).first_raw().unwrap_or(binary)
            };
            (Response::from_file(input).boxed(), kind)
        }
    };
    Some(response.with_header(Header::from_bytes("Content-Type", kind).unwrap()))
}

fn serve(request: Request, host: &str, root: &Path, grants: &Grants) {
    let mut hosts = request.headers().iter().filter(|h| h.field.equiv("Host"));
    let local = request.remote_addr().is_some_and(|a| a.ip().is_loopback())
        && hosts.next().is_some_and(|h| h.value.as_str() == host)
        && hosts.next().is_none();
    let path = request.url().split('?').next().unwrap_or("");
    let picked = path.starts_with("/_file/");
    let protected = picked || path.starts_with("/vendor/studio/");
    // The editor fetches these resources from its own origin. Prevent a
    // different page from starting expensive decodes by embedding their URLs.
    let unrelated = protected
        && request.headers().iter().any(|h| {
            h.field.equiv("Sec-Fetch-Site") && h.value.as_str() != "same-origin"
                || h.field.equiv("Origin") && h.value.as_str().strip_prefix("http://") != Some(host)
        });
    let headers = || {
        [
        Header::from_bytes("X-Content-Type-Options","nosniff").unwrap(),
        Header::from_bytes("Referrer-Policy","no-referrer").unwrap(),
        Header::from_bytes("Content-Security-Policy","default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' data: blob:; worker-src 'self' blob:; frame-ancestors 'self'; object-src 'none'; base-uri 'none'").unwrap(),
    ]
    };
    if !local || unrelated || request.method() != &Method::Get {
        let _ = request.respond(Response::empty(403));
        return;
    }
    if let Some(id) = path
        .strip_prefix("/vendor/studio/")
        .and_then(|s| s.strip_suffix(".gz"))
    {
        if let Some(mut response) = module_response(&tools::packs(), id, request.headers()) {
            for header in headers() {
                response.add_header(header);
            }
            // Each field has already passed the loopback checks above. Keep
            // tiny_http's response handling and coalesce the small socket writes.
            if response.status_code().0 == 200 {
                use std::io::{BufWriter, Write};
                let version = request.http_version().clone();
                let fields = request.headers().to_vec();
                let mut out = BufWriter::with_capacity(256 * 1024, request.into_writer());
                let _ = response
                    .raw_print(&mut out, version, &fields, false, None)
                    .and_then(|()| out.flush());
            } else {
                let _ = request.respond(response);
            }
            return;
        }
    } else {
        let target = if picked {
            grants
                .lock()
                .ok()
                .and_then(|mut list| list.remove(path))
                .filter(|(created, _)| created.elapsed() < GRANT_TTL)
                .map(|(_, file)| file)
        } else {
            asset(root, path).map(Input::Path)
        };
        if let Some(mut response) = target.and_then(|file| file_response(file, picked)) {
            response.add_header(Header::from_bytes("Cache-Control", "no-store").unwrap());
            if picked {
                response.add_header(
                    Header::from_bytes("Cross-Origin-Resource-Policy", "same-origin").unwrap(),
                );
            }
            for header in headers() {
                response.add_header(header);
            }
            let _ = request.respond(response);
            return;
        }
    }
    let _ = request.respond(Response::empty(404));
}

impl LocalTools {
    fn start() -> Result<Self> {
        let root = tools::web_root()
            .canonicalize()
            .context("편집기 리소스를 찾을 수 없습니다.")?;
        ensure!(
            root.join("index.html").is_file(),
            "편집기 리소스를 다시 빌드하세요."
        );
        let server = Arc::new(Server::http("127.0.0.1:0").map_err(|e| anyhow!("{e}"))?);
        let host = server.server_addr().to_string();
        let grants = Grants::default();
        for _ in 0..4 {
            let (server, host, root, grants) =
                (server.clone(), host.clone(), root.clone(), grants.clone());
            std::thread::spawn(move || {
                for request in server.incoming_requests() {
                    serve(request, &host, &root, &grants)
                }
            });
        }
        Ok(Self { host, grants })
    }
    fn url(&self, id: &str, path: Option<&Path>) -> Result<String> {
        let input = if let Some(path) = path {
            let path = path.canonicalize()?;
            ensure!(
                legacy::Format::from_path(&path).is_none(),
                "원본 문서를 Folio에서 직접 열어 주세요."
            );
            ensure!(
                path.is_file() && path.metadata()?.len() <= MAX_INPUT,
                "512MB 이하 파일을 선택하세요."
            );
            Some(Input::Path(path))
        } else {
            None
        };
        self.grant(id, input)
    }
    fn word_url(&self, snapshot: legacy::WordSnapshot) -> Result<(String, PathBuf)> {
        let path = snapshot.path().to_path_buf();
        let url = self.grant("word", Some(Input::Word(snapshot)))?;
        Ok((url, path))
    }
    fn grant(&self, id: &str, input: Option<Input>) -> Result<String> {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("folio", id);
        if let Some(input) = input {
            let path = match &input {
                Input::Path(path) => path.as_path(),
                Input::Word(snapshot) => snapshot.path(),
            };
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .context("파일 이름을 확인하세요.")?;
            let token = format!("/_file/{}", Uuid::new_v4());
            query.append_pair("url", &token).append_pair("name", name);
            let mut grants = self
                .grants
                .lock()
                .map_err(|_| anyhow!("파일을 열 수 없습니다."))?;
            grants.retain(|_, (at, _)| at.elapsed() < GRANT_TTL);
            if let Input::Word(snapshot) = &input {
                let pending: usize = grants
                    .values()
                    .map(|(_, file)| match file {
                        Input::Word(data) => data.len(),
                        Input::Path(_) => 0,
                    })
                    .sum();
                check_word_budget(pending, snapshot.len())?;
            }
            grants.insert(token, (Instant::now(), input));
        }
        Ok(format!("http://{}/#{}", self.host, query.finish()))
    }
}

fn session() -> Result<&'static LocalTools> {
    static SESSION: OnceLock<LocalTools> = OnceLock::new();
    // GPUI runs all open actions on the UI thread.
    if SESSION.get().is_none() {
        let _ = SESSION.set(LocalTools::start()?);
    }
    Ok(SESSION.get().unwrap())
}

pub fn open(id: &str, path: Option<&Path>, cx: &mut gpui::App) -> Result<()> {
    let target = session()?.url(id, path)?;
    cx.open_url(&target);
    Ok(())
}

pub fn open_word(snapshot: legacy::WordSnapshot, cx: &mut gpui::App) -> Result<PathBuf> {
    let session = session()?;
    let (target, path) = session.word_url(snapshot)?;
    cx.open_url(&target);
    // Also release abandoned snapshots when the user never opens another file.
    let timer = cx.background_executor().timer(GRANT_TTL);
    cx.background_spawn(async move {
        timer.await;
        if let Ok(mut list) = session.grants.lock() {
            list.retain(|_, (at, _)| at.elapsed() < GRANT_TTL);
        }
    })
    .detach();
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cached_engines_revalidate_exactly_the_installed_pack() {
        let dir = tempfile::tempdir().unwrap();
        let file = "cad.ofw";
        assert!(module_response(dir.path(), "../cad", &[]).is_none());
        assert!(module_response(dir.path(), "cad", &[]).is_none());
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../vendor/studio")
            .join(file);
        if !source.is_file() {
            return; // Source-only checkout.
        }
        let path = dir.path().join(file);
        std::fs::copy(&source, &path).unwrap();
        let initial = module_response(dir.path(), "cad", &[]).unwrap();
        assert_eq!(initial.status_code().0, 200);
        assert!(initial.data_length().unwrap() > 0);
        let tag = initial
            .headers()
            .iter()
            .find(|h| h.field.equiv("ETag"))
            .unwrap()
            .value
            .clone();
        let mut raw = vec![];
        initial.into_reader().read_to_end(&mut raw).unwrap();
        assert_eq!(
            reader::digest(&raw),
            reader::metadata()["adapted"]["cad"]["wasm"]
        );
        let request = [Header::from_bytes("If-None-Match", tag.as_str()).unwrap()];
        let reused = module_response(dir.path(), "cad", &request).unwrap();
        assert_eq!(reused.status_code().0, 304);
        assert_eq!(reused.data_length(), Some(0));
        let mut bytes = std::fs::read(&path).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        std::fs::write(&path, bytes).unwrap();
        assert!(module_response(dir.path(), "cad", &request).is_none());
    }
    #[test]
    fn resources_stay_in_web_root() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().canonicalize().unwrap();
        std::fs::write(base.join("index.html"), "home").unwrap();
        assert_eq!(asset(&base, "/"), Some(base.join("index.html")));
        for path in [
            "/../index.html",
            "/..%2findex.html",
            "/C:/windows",
            "/foo%5c..%5cindex.html",
            "//index.html",
        ] {
            assert!(asset(&base, path).is_none());
        }
    }

    #[test]
    fn legacy_grants_bound_each_document_and_the_total_pending_bytes() -> Result<()> {
        let limit = crate::MAX_DOCUMENT_BYTES;
        check_word_budget(limit, limit)?;
        assert!(check_word_budget(limit + 1, limit).is_err());
        assert!(check_word_budget(0, limit + 1).is_err());
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("large.rtf");
        File::create(&path)?.set_len(limit as u64 + 1)?;
        let format = legacy::Format::from_path(&path).unwrap();
        assert!(
            format
                .snapshot(&path)
                .err()
                .unwrap()
                .to_string()
                .contains("32MB")
        );
        Ok(())
    }

    #[test]
    fn loopback_serves_only_local_assets_and_one_use_inputs() {
        use std::io::{Read, Write};
        use std::net::TcpStream;
        let dir = tempfile::tempdir().unwrap();
        let web = dir.path().join("web");
        std::fs::create_dir(&web).unwrap();
        let web = web.canonicalize().unwrap();
        let picked = dir.path().join("작업 + 1.md");
        std::fs::write(&picked, "private contents").unwrap();
        std::fs::write(web.join("index.html"), "home").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&picked, web.join("outside")).unwrap();
        let server = Server::http("127.0.0.1:0").unwrap();
        let session = LocalTools {
            host: server.server_addr().to_string(),
            grants: Grants::default(),
        };
        let call = |method: &str, path: &str, host: &str, extra: &str| {
            let mut client = TcpStream::connect(&session.host).unwrap();
            let limit = Duration::from_secs(5);
            client.set_read_timeout(Some(limit)).unwrap();
            write!(
                client,
                "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n{extra}\r\n"
            )
            .unwrap();
            let request = server.recv_timeout(limit).unwrap().unwrap();
            serve(request, &session.host, &web, &session.grants);
            let mut response = String::new();
            client.read_to_string(&mut response).unwrap();
            response
        };
        let get = |path| call("GET", path, &session.host, "");
        let token = || {
            let url = session.url("editor", Some(&picked)).unwrap();
            let url = url::Url::parse(&url).unwrap();
            let query = url::form_urlencoded::parse(url.fragment().unwrap().as_bytes())
                .into_owned()
                .collect::<HashMap<_, _>>();
            assert_eq!(query["name"], "작업 + 1.md");
            let path = &query["url"];
            Uuid::parse_str(path.strip_prefix("/_file/").unwrap()).unwrap();
            path.clone()
        };
        assert!(get("/?v=1").ends_with("home"));
        assert!(get("/%2e%2e/index.html").starts_with("HTTP/1.1 404"));
        assert!(get("/outside").starts_with("HTTP/1.1 404"));
        assert!(get("/vendor/studio/fake.gz").starts_with("HTTP/1.1 404"));
        let path = token();
        for response in [
            call("GET", &path, "other.invalid", ""),
            call("POST", &path, &session.host, "Content-Length: 0\r\n"),
            call(
                "GET",
                &path,
                &session.host,
                "Origin: https://other.invalid\r\n",
            ),
            call(
                "GET",
                &path,
                &session.host,
                "Sec-Fetch-Site: cross-site\r\n",
            ),
        ] {
            assert!(response.starts_with("HTTP/1.1 403"));
        }
        let contents = call(
            "GET",
            &path,
            &session.host,
            "Sec-Fetch-Site: same-origin\r\n",
        );
        assert!(contents.ends_with("private contents"));
        assert!(contents.contains("Cache-Control: no-store"));
        assert!(contents.contains("Cross-Origin-Resource-Policy: same-origin"));
        assert!(get(&path).starts_with("HTTP/1.1 404"));
        let expired = token();
        session.grants.lock().unwrap().get_mut(&expired).unwrap().0 -= GRANT_TTL;
        assert!(get(&expired).starts_with("HTTP/1.1 404"));

        let word = dir.path().join("검사된 문서.DOC");
        let approved = r"{\rtf1\ansi approved}";
        let checked_token = || {
            std::fs::write(&word, approved).unwrap();
            assert!(session.url("editor", Some(&word)).is_err());
            let snapshot = legacy::Format::from_path(&word)
                .unwrap()
                .snapshot(&word)
                .unwrap();
            let (url, source) = session.word_url(snapshot).unwrap();
            assert_eq!(source, word.canonicalize().unwrap());
            let url = url::Url::parse(&url).unwrap();
            let query = url::form_urlencoded::parse(url.fragment().unwrap().as_bytes())
                .into_owned()
                .collect::<HashMap<_, _>>();
            assert_eq!(query["folio"], "word");
            assert_eq!(query["name"], "검사된 문서.DOC");
            query["url"].clone()
        };
        let path = checked_token();
        let replacement = r"{\rtf1\ansi\object blocked}";
        std::fs::write(&word, replacement).unwrap();
        let contents = get(&path);
        assert!(contents.ends_with(approved));
        assert!(contents.contains("Cache-Control: no-store"));
        assert!(contents.contains("Cross-Origin-Resource-Policy: same-origin"));
        assert_eq!(std::fs::read_to_string(&word).unwrap(), replacement);
        assert!(get(&path).starts_with("HTTP/1.1 404"));
        let expired = checked_token();
        session.grants.lock().unwrap().get_mut(&expired).unwrap().0 -= GRANT_TTL;
        assert!(get(&expired).starts_with("HTTP/1.1 404"));
    }
}
