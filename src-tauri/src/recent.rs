//! Local document history. The webview can only add a path already granted by
//! the picker, a successful save or an OS open. Reopening is never a general
//! read-by-path command.
use super::{
    atomic_write, file_identity, read_document, DocumentAccess, DocumentFile, DocumentFormat,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

const LIMIT: usize = 12;
static HISTORY: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug)]
pub(crate) struct Entry {
    path: PathBuf,
    name: String,
    time: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Update {
    Record,
    Forget,
    Clear,
}

fn location(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("recent-documents.json"))
        .map_err(|_| "최근 문서 폴더를 확인할 수 없습니다.".into())
}

fn read(file: &Path) -> Result<Vec<Entry>, String> {
    match std::fs::read(file) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "최근 문서 목록을 읽지 못했습니다.".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("최근 문서 목록에 접근하지 못했습니다.".into()),
    }
}

fn update(
    file: &Path,
    access: &DocumentAccess,
    action: Update,
    path: Option<PathBuf>,
) -> Result<Vec<Entry>, String> {
    let _guard = HISTORY
        .lock()
        .map_err(|_| "최근 문서 목록을 갱신하지 못했습니다.")?;
    let mut entries = read(file).unwrap_or_default();
    if matches!(action, Update::Clear) {
        entries.clear();
    } else {
        let path = path.ok_or("최근 문서 경로가 없습니다.")?;
        entries.retain(|item| item.path != path);
        if matches!(action, Update::Record) {
            if !path.is_absolute() || !access.contains(&path)? {
                return Err("앱에서 직접 열거나 저장한 문서만 기록할 수 있습니다.".into());
            }
            DocumentFormat::from_path(&path)?;
            let name = file_identity(&path)?.name;
            let time = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            entries.insert(0, Entry { path, name, time });
            entries.truncate(LIMIT);
        }
    }
    std::fs::create_dir_all(file.parent().ok_or("최근 문서 폴더가 없습니다.")?)
        .map_err(|_| "최근 문서 폴더를 만들지 못했습니다.")?;
    atomic_write(
        file,
        &serde_json::to_vec(&entries).map_err(|_| "목록을 저장하지 못했습니다.")?,
    )?;
    Ok(entries)
}

fn reopen(file: &Path, path: &Path) -> Result<DocumentFile, String> {
    if !path.is_absolute() || !read(file)?.iter().any(|entry| entry.path == path) {
        return Err("최근 문서 목록에 없습니다. 파일 열기로 다시 선택하세요.".into());
    }
    DocumentFormat::from_path(path)?;
    // Never follow a replacement symlink to a different, unapproved location.
    if path.canonicalize().as_deref().ok() != Some(path) || !path.is_file() {
        return Err("파일이 이동되었거나 접근할 수 없습니다. 파일 열기로 다시 선택하세요.".into());
    }
    let identity = file_identity(path)?;
    let bytes = read_document(path)?;
    Ok(DocumentFile {
        path: identity.path,
        name: identity.name,
        #[cfg(not(target_os = "android"))]
        version: super::document_version(&bytes),
        bytes,
    })
}

#[tauri::command]
pub(crate) async fn list_recent_documents(app: tauri::AppHandle) -> Result<Vec<Entry>, String> {
    read(&location(&app)?)
}

#[tauri::command]
pub(crate) async fn update_recent_documents(
    app: tauri::AppHandle,
    access: tauri::State<'_, DocumentAccess>,
    action: Update,
    path: Option<PathBuf>,
) -> Result<Vec<Entry>, String> {
    update(&location(&app)?, &access, action, path)
}

#[tauri::command]
pub(crate) async fn open_recent_document(
    app: tauri::AppHandle,
    access: tauri::State<'_, DocumentAccess>,
    path: PathBuf,
) -> Result<tauri::ipc::Response, String> {
    let file = location(&app)?;
    let document = tauri::async_runtime::spawn_blocking(move || reopen(&file, &path))
        .await
        .map_err(|_| "최근 문서를 열지 못했습니다.")??;
    access.allow(Path::new(&document.path))?;
    #[cfg(target_os = "android")]
    {
        let message = app
            .state::<super::mobile_transfer::Transfers>()
            .open(document)?;
        serde_json::to_string(&message)
            .map(tauri::ipc::Response::new)
            .map_err(|_| "최근 문서를 전송하지 못했습니다.".to_string())
    }
    #[cfg(not(target_os = "android"))]
    super::document_ipc::opened(Some(document))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_only_authorized_files_reads_current_bytes_and_forgets_without_deletion() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().canonicalize().unwrap();
        let file = dir.join("history.json");
        let access = DocumentAccess::default();
        let path = dir.join("한글.md");
        std::fs::write(&path, "원문").unwrap();
        assert!(update(&file, &access, Update::Record, Some(path.clone())).is_err());
        assert!(reopen(&file, &path).is_err());
        access.allow(&path).unwrap();
        update(&file, &access, Update::Record, Some(path.clone())).unwrap();
        std::fs::write(&path, "외부에서 수정").unwrap();
        assert_eq!(
            reopen(&file, &path).unwrap().bytes,
            "외부에서 수정".as_bytes()
        );
        update(&file, &access, Update::Forget, Some(path.clone())).unwrap();
        assert!(reopen(&file, &path).is_err());
        assert!(path.exists());
    }

    #[test]
    fn history_is_bounded_deduplicated_and_clearable() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("history.json");
        let access = DocumentAccess::default();
        for n in (0..=LIMIT).chain([1]) {
            let path = temp.path().join(format!("문서{n}.docx"));
            access.allow(&path).unwrap();
            update(&file, &access, Update::Record, Some(path)).unwrap();
        }
        let list = read(&file).unwrap();
        assert_eq!(list.len(), LIMIT);
        assert_eq!(list[0].name, "문서1.docx");
        assert_eq!(list[1].name, format!("문서{LIMIT}.docx"));
        assert!(!list.iter().any(|entry| entry.name == "문서0.docx"));
        update(&file, &access, Update::Clear, None).unwrap();
        assert!(read(&file).unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_retargeted_paths() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().canonicalize().unwrap();
        let file = dir.join("history.json");
        let path = dir.join("a.md");
        let target = dir.join("b.md");
        let access = DocumentAccess::default();
        access.allow(&path).unwrap();
        update(&file, &access, Update::Record, Some(path.clone())).unwrap();
        assert!(reopen(&file, &path).is_err());
        std::fs::write(&target, "다른 파일").unwrap();
        std::os::unix::fs::symlink(target, &path).unwrap();
        assert!(reopen(&file, &path).is_err());
    }
}
