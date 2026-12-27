//! Android SAF and PrintManager bridge. Only native picker/intent grants authorize URIs.
use crate::mobile_transfer::{Opened, Payload, Transfers};
use crate::{DocumentFile, DocumentFormat, SavedFile};
use serde::Deserialize;
use serde_json::json;
use std::{collections::HashMap, io::Write, path::Path, sync::Mutex};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    AppHandle, Manager, Wry,
};

struct Mobile(PluginHandle<Wry>);

// Android draws these messages outside the WebView. Keep the language with
// each save/print request, including any later picker or spooler callbacks.
fn ui_language(app: &AppHandle) -> &'static str {
    app.state::<crate::DesktopLanguage>().text("ko", "en")
}

#[derive(Default)]
struct Grants(Mutex<HashMap<String, String>>);
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Picked {
    uri: String,
    name: String,
    cache_path: String,
    shared: bool,
}

pub fn init() -> TauriPlugin<Wry> {
    Builder::new("officer-mobile")
        .setup(|app, api| {
            app.manage(Mobile(api.register_android_plugin(
                "com.estimate.editor",
                "OfficerMobilePlugin",
            )?));
            app.manage(Grants::default());
            app.manage(Transfers::default());
            Ok(())
        })
        .build()
}
async fn call<T: serde::de::DeserializeOwned>(
    app: &AppHandle,
    command: &str,
    args: serde_json::Value,
) -> Result<T, String> {
    app.state::<Mobile>()
        .0
        .run_mobile_plugin_async(command, args)
        .await
        .map_err(|e| e.to_string())
}
impl Grants {
    fn open_path(&self, uri: &str, name: &str, shared: bool) -> Result<String, String> {
        let url = tauri::Url::parse(uri).map_err(|_| "문서 주소가 올바르지 않습니다.")?;
        if url.scheme() != "content" {
            return Err("Android 문서 제공자의 파일만 사용할 수 있습니다.".into());
        }
        // SEND imports bytes without a destination. A later VIEW of the same
        // URI can arrive before the user accepts or cancels the switch.
        // Never give the import a path or replace an existing direct grant.
        if shared {
            return Ok(String::new());
        }
        self.0
            .lock()
            .map_err(|_| "문서 권한을 보관하지 못했습니다.")?
            .insert(uri.into(), name.into());
        Ok(uri.into())
    }

    fn destination(
        &self,
        path: Option<String>,
        suggested_name: &str,
    ) -> Result<(Option<String>, String), String> {
        match path {
            Some(uri) if uri.is_empty() => Ok((None, shared_copy_name(suggested_name))),
            Some(uri) => {
                let name = self
                    .0
                    .lock()
                    .map_err(|_| "문서 권한을 확인하지 못했습니다.")?
                    .get(&uri)
                    .cloned()
                    .ok_or("이 파일을 다시 열거나 다른 이름으로 저장해 주세요.")?;
                Ok((Some(uri), name))
            }
            None => Ok((None, crate::suggested_document_name(suggested_name))),
        }
    }
}

// Use a language-neutral picker counter. Keep years such as "(2026)" and
// reserve space for both the counter and extension within the usual limits.
fn shared_copy_name(name: &str) -> String {
    let safe = crate::suggested_document_name(name);
    let Some((stem, ext)) = safe.rsplit_once('.') else {
        return safe;
    };
    let (base, next) = stem
        .strip_suffix(')')
        .and_then(|s| s.rsplit_once(" ("))
        .filter(|(base, n)| {
            !base.is_empty()
                && n.len() <= 3
                && !n.starts_with('0')
                && n.bytes().all(|b| b.is_ascii_digit())
        })
        .and_then(|(base, n)| Some((base, n.parse::<u16>().ok()? + 1)))
        .unwrap_or((stem, 1));
    let suffix = format!(" ({next}).{ext}");
    let mut result = String::new();
    for ch in base.chars().take(120 - suffix.len()) {
        if result.len() + ch.len_utf8() + suffix.len() > 240 {
            break;
        }
        result.push(ch);
    }
    result.push_str(&suffix);
    result
}

async fn picked(app: &AppHandle, method: &str) -> Result<Option<Opened>, String> {
    let Some(result) = call::<Option<Picked>>(app, method, json!({})).await? else {
        return Ok(None);
    };
    // The plugin alone creates these private cache files; reject any unexpected location.
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let (result, bytes) = tauri::async_runtime::spawn_blocking(move || {
        let cache = cache.canonicalize().map_err(|e| e.to_string())?;
        let path = Path::new(&result.cache_path)
            .canonicalize()
            .map_err(|_| "문서 임시 파일을 찾지 못했습니다.")?;
        if !path.starts_with(&cache) {
            return Err("문서 임시 경로가 올바르지 않습니다.".to_string());
        }
        let bytes = crate::read_document_bytes_android(&path);
        let _ = std::fs::remove_file(path);
        let bytes = bytes?;
        let format = DocumentFormat::from_path(Path::new(&result.name))?;
        crate::validate_document_bytes(&bytes, format)?;
        Ok((result, bytes))
    })
    .await
    .map_err(|_| "문서를 확인하지 못했습니다.")??;
    let path = app
        .state::<Grants>()
        .open_path(&result.uri, &result.name, result.shared)?;
    app.state::<Transfers>()
        .open(DocumentFile {
            path,
            name: result.name,
            bytes,
        })
        .map(Some)
}
#[tauri::command]
pub async fn open_document(app: AppHandle) -> Result<Option<Opened>, String> {
    picked(&app, "open").await
}
#[tauri::command]
pub async fn take_opened_document(app: AppHandle) -> Result<Option<Opened>, String> {
    picked(&app, "takeOpened").await
}

pub async fn leave_editor(app: AppHandle) -> Result<(), String> {
    call(&app, "leave", json!({})).await
}

#[tauri::command]
pub async fn save_document(
    app: AppHandle,
    bytes: Payload,
    path: Option<String>,
    suggested_name: String,
) -> Result<Option<SavedFile>, String> {
    let bytes = app.state::<Transfers>().consume(bytes)?;
    let (destination, name) = app.state::<Grants>().destination(path, &suggested_name)?;
    let format = DocumentFormat::from_path(Path::new(&name))?;
    if !format.can_save() {
        return Err("DOCX, XLSX 또는 PPTX 사본으로 저장해 주세요.".into());
    }
    let staged = stage_document(&app, bytes, format).await?;
    let saved = call::<Option<SavedFile>>(
        &app,
        "save",
        json!({"uri":destination,"name":name,"cachePath":staged.path(),
            "uiLanguage":ui_language(&app)}),
    )
    .await?;
    if let Some(saved) = &saved {
        app.state::<Grants>()
            .open_path(&saved.path, &saved.name, false)?;
    }
    Ok(saved)
}

// Keep package checks and disk I/O off the async command executor. This drops
// the original payload before opening a potentially long-lived system dialog.
async fn stage_document(
    app: &AppHandle,
    bytes: Vec<u8>,
    format: DocumentFormat,
) -> Result<tempfile::NamedTempFile, String> {
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::validate_document_bytes(&bytes, format)?;
        std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
        let mut file = tempfile::NamedTempFile::new_in(cache).map_err(|e| e.to_string())?;
        file.write_all(&bytes)
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| "문서를 준비하지 못했습니다.")?;
        Ok(file)
    })
    .await
    .map_err(|_| "문서를 준비하지 못했습니다.")?
}

#[tauri::command]
pub async fn read_markdown_image(path: String, href: String) -> Result<String, String> {
    let _ = (path, href);
    Err("Android에서는 Markdown에 이미지를 포함하거나 웹 이미지 주소를 사용해 주세요. 문서 선택 권한은 주변 폴더까지 허용하지 않습니다.".into())
}
#[tauri::command]
pub async fn open_markdown_link(app: AppHandle, href: String) -> Result<(), String> {
    let url = tauri::Url::parse(&href).map_err(|_| "링크가 올바르지 않습니다.")?;
    if !matches!(url.scheme(), "https" | "http" | "mailto")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("웹 주소 또는 이메일 링크만 열 수 있습니다.".into());
    }
    call(&app, "openLink", json!({"href":href})).await
}
#[tauri::command]
pub async fn print_document(
    app: AppHandle,
    html: String,
    page: Option<crate::PrintPage>,
    pages: Option<Vec<crate::PrintPage>>,
) -> Result<bool, String> {
    let page = page.unwrap_or_default().validate()?;
    crate::print_data_url(&html)?;
    if let Some(pages) = pages {
        crate::mixed_document_print::validate_pages(&pages)?;
        if pages
            .iter()
            .any(|p| (p.width - page.width).abs() > 0.1 || (p.height - page.height).abs() > 0.1)
        {
            return Err("Android 웹 문서 인쇄는 한 가지 용지 크기를 사용합니다. 서로 다른 크기의 쪽은 PDF로 내보낸 뒤 인쇄해 주세요.".into());
        }
    }
    call(
        &app,
        "printHtml",
        json!({"html":html,"width":page.width,"height":page.height,
            "uiLanguage":ui_language(&app)}),
    )
    .await
}
pub async fn print_pdf(
    app: AppHandle,
    bytes: Vec<u8>,
    name: String,
    dimensions: Option<(u32, u32, u32)>,
) -> Result<bool, String> {
    let file = stage_document(&app, bytes, DocumentFormat::Pdf).await?;
    let (width, height, pages) = dimensions.unwrap_or_default();
    // The adapter owns an open descriptor before this temporary path is unlinked.
    call(
        &app,
        "printPdf",
        json!({"cachePath":file.path(), "name": name,
        "width": width, "height": height, "pages":pages, "uiLanguage":ui_language(&app)}),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::{shared_copy_name, Grants};

    const ORIGINAL: &str = "content://docs/document/primary%3Aoriginal";
    const COPY: &str = "content://docs/document/primary%3Acopy";

    #[test]
    fn cancelled_view_cannot_redirect_a_shared_import_to_the_original() {
        let grants = Grants::default();
        let shared = grants.open_path(ORIGINAL, "저장 · 열.md", true).unwrap();
        assert!(shared.is_empty());
        assert!(grants
            .destination(Some(ORIGINAL.into()), "원본.md")
            .is_err());

        // A second VIEW arrives, then Back cancels the document switch.
        grants.open_path(ORIGINAL, "원본.md", false).unwrap();
        let save = || {
            grants
                .destination(Some(shared.clone()), "저장 · 열.md")
                .unwrap()
        };
        assert_eq!(save(), (None, "저장 · 열 (1).md".to_string()));
        // Cancelling the picker and retrying must still ask for a new file.
        assert_eq!(save().0, None);
        let chosen = grants.open_path(COPY, "새 파일.md", false).unwrap();
        assert_eq!(
            grants.destination(Some(chosen), "저장 · 열.md").unwrap(),
            (Some(COPY.into()), "새 파일.md".into())
        );
    }

    #[test]
    fn a_cancelled_share_never_replaces_the_existing_direct_grant() {
        let grants = Grants::default();
        let direct = grants.open_path(ORIGINAL, "원본.XLSX", false).unwrap();
        let shared = grants.open_path(ORIGINAL, "shared.XLSX", true).unwrap();
        assert_eq!(
            grants.destination(Some(shared), "shared.XLSX").unwrap().0,
            None
        );
        assert_eq!(
            grants.destination(Some(direct), "shared.XLSX").unwrap(),
            (Some(ORIGINAL.into()), "원본.XLSX".into())
        );
        assert_eq!(
            grants.destination(None, "Save As.XLSX").unwrap(),
            (None, "Save As.XLSX".into())
        );
        assert!(grants
            .open_path("file:///tmp/test.md", "test.md", true)
            .is_err());
    }

    #[test]
    fn shared_copy_suggestions_preserve_extension_and_fit_the_picker() {
        assert_eq!(
            shared_copy_name("보고서 (2026).docx"),
            "보고서 (2026) (1).docx"
        );
        assert_eq!(
            shared_copy_name("folder/회의.자료 (2).PPTX"),
            "회의.자료 (3).PPTX"
        );
        for stem in ["x".repeat(200), "자료".repeat(80)] {
            let name = shared_copy_name(&format!("{stem}.XLSX"));
            assert!(name.ends_with(" (1).XLSX"));
            assert!(name.chars().count() <= 120 && name.len() <= 240);
        }
    }
}
