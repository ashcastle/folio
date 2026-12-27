//! Embedded editors receive bytes over a private channel, never native paths.
//! Keep the large compressed modules out of the launcher and map only one at a time.
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
#[cfg(officer_studio)]
use tauri::{
    ipc::{InvokeBody, Request, Response},
    Manager,
};
#[cfg(officer_studio)]
use tauri_plugin_dialog::DialogExt;
#[path = "../../engines/studio/packed.rs"]
mod packed;

fn metadata() -> &'static serde_json::Value {
    static METADATA: OnceLock<serde_json::Value> = OnceLock::new();
    METADATA.get_or_init(|| {
        serde_json::from_str(include_str!("../../vendor/studio.json"))
            .expect("verified editor manifest")
    })
}

fn read_pack(path: &std::path::Path, id: &str, file: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let invalid = "편집기와 앱 버전이 일치하지 않습니다. Folio 설치 파일을 확인하세요.";
    const LIMIT: u64 = 96 * 1024 * 1024;
    let unreadable = "편집기를 읽지 못했습니다. Folio 설치 파일을 확인하세요.";
    let source = std::fs::File::open(path).map_err(|_| unreadable)?;
    let attrs = source.metadata().map_err(|_| unreadable)?;
    let len = attrs.len();
    if !attrs.is_file() || !(20..=LIMIT).contains(&len) {
        return Err(invalid.into());
    }
    // Reserve once and allow one extra byte to catch changes during the read.
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(len as usize + 1)
        .map_err(|_| unreadable)?;
    source
        .take(len + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| unreadable)?;
    let expected = &metadata()["files"][format!("vendor/studio/{file}")];
    if bytes.len() != len as usize
        || expected.as_str() != Some(&format!("{:x}", Sha256::digest(&bytes)))
    {
        return Err(invalid.into());
    }
    let n = packed::size(&bytes)?;
    if metadata()["adapted"][id]["bytes"].as_u64() != Some(n as u64) {
        return Err(invalid.into());
    }
    let mut raw = vec![0; n];
    packed::decode_into(&bytes, &mut raw)?;
    Ok(raw)
}

fn pack(id: &str) -> Result<&'static str, String> {
    match id {
        "solid" => Ok("solid.ofw"),
        "photo" => Ok("photo.ofw"),
        "cad" => Ok("cad.ofw"),
        "film" => Ok("film.ofw"),
        "texture" => Ok("texture.ofw"),
        "effect" => Ok("effect.ofw"),
        "sound" => Ok("sound.ofw"),
        "light" => Ok("light.ofw"),
        "vector" => Ok("vector.ofw"),
        "fig" => Ok("fig.ofw"),
        "design" => Ok("design.ofw"),
        "ani" => Ok("ani.ofw"),
        "material" => Ok("material.ofw"),
        "word" => Ok("word.ofw"),
        "grid" => Ok("grid.ofw"),
        "deck" => Ok("deck.ofw"),
        "pdf" => Ok("pdf.ofw"),
        _ => Err("등록되지 않은 편집기입니다.".into()),
    }
}
// A Linux release built with a custom CARGO_TARGET_DIR may be portable.
// Tauri recognises "target/release", but otherwise looks in the system
// installation. Never look in the working directory or replace a broken pack.
#[cfg(any(test, all(officer_studio, target_os = "linux")))]
fn linux_pack_path(
    installed: std::path::PathBuf,
    executable: Option<&std::path::Path>,
    file: &str,
) -> std::path::PathBuf {
    if matches!(installed.try_exists(), Ok(false)) {
        if let Some(dir) = executable
            .filter(|p| p.is_absolute())
            .and_then(|p| p.parent())
        {
            let adjacent = dir.join("studio").join(file);
            if adjacent.is_file() {
                return adjacent;
            }
        }
    }
    installed
}

#[cfg(officer_studio)]
#[tauri::command]
pub async fn studio_engine(app: tauri::AppHandle, id: String) -> Result<Response, String> {
    let file = pack(&id)?;
    let path = app
        .path()
        .resource_dir()
        .map_err(|_| "편집기 폴더를 찾을 수 없습니다.")?
        .join("studio")
        .join(file);
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "linux")]
        let path = linux_pack_path(path, std::env::current_exe().ok().as_deref(), file);
        read_pack(&path, &id, file).map(Response::new)
    })
    .await
    .map_err(|_| "편집기를 불러오지 못했습니다.".to_string())?
}

fn export_name(header: &str) -> Result<(String, String), String> {
    let bad = "저장할 파일 이름을 확인하세요.";
    if header.len() > 1024 {
        return Err(bad.into());
    }
    let name = String::from_utf8(STANDARD.decode(header).map_err(|_| bad)?).map_err(|_| bad)?;
    if name.len() > 240
        || name.starts_with('.')
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
        || name.trim() != name
    {
        return Err(bad.into());
    }
    let ext = name.rsplit_once('.').ok_or(bad)?.1.to_ascii_lowercase();
    if !matches!(
        ext.as_str(),
        "pcraft"
            | "psd"
            | "psb"
            | "psdt"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "tif"
            | "tiff"
            | "bmp"
            | "gif"
            | "avif"
            | "ico"
            | "exr"
            | "hdr"
            | "tga"
            | "qoi"
            | "ora"
            | "dds"
            | "jxl"
            | "heic"
            | "ppm"
            | "pgm"
            | "pbm"
            | "pnm"
            | "ase"
            | "abr"
            | "aco"
            | "act"
            | "asl"
            | "pat"
            | "grd"
            | "gpl"
            | "svg"
            | "eps"
            | "pdf"
            | "cad"
            | "dxf"
            | "dwg"
            | "dwt"
            | "dws"
            | "sat"
            | "stl"
            | "obj"
            | "ply"
            | "3mf"
            | "step"
            | "stp"
            | "glb"
            | "gltf"
            | "mtl"
            | "off3d"
            | "sc"
            | "solidcraft"
            | "iges"
            | "igs"
            | "urdf"
            | "fcpkg"
            | "ecpkg"
            | "tcraft"
            | "txproj"
            | "tcproj"
            | "texturecraft"
            | "fcproj"
            | "fcpxml"
            | "prproj"
            | "ecproj"
            | "aep"
            | "aepx"
            | "eproj"
            | "scproj"
            | "scraft"
            | "scraftz"
            | "soundcraft"
            | "otio"
            | "aaf"
            | "edl"
            | "omf"
            | "mxf"
            | "mp4"
            | "m4v"
            | "mov"
            | "mkv"
            | "webm"
            | "avi"
            | "srt"
            | "vtt"
            | "ass"
            | "m4a"
            | "mp3"
            | "wav"
            | "flac"
            | "ogg"
            | "opus"
            | "aac"
            | "aiff"
            | "aif"
            | "mid"
            | "midi"
            | "bwf"
            | "xml"
            | "txt"
            | "json"
            | "csv"
            | "cube"
            | "zip"
            | "mcraft"
            | "mcmat"
            | "anicraft"
            | "vectorcraft"
            | "figcraft"
            | "fig"
            | "designcraft"
            | "olight"
            | "xmp"
            | "ai"
            | "pptx"
            | "odt"
            | "rtf"
            | "md"
            | "tsv"
            | "xlsx"
            | "docx"
            | "ppsx"
            | "potx"
            | "deckcraft"
            | "epub"
            | "lottie"
            | "apng"
    ) {
        return Err(format!(
            ".{ext} 형식은 아직 지원하지 않습니다. 다른 형식으로 내보내세요."
        ));
    }
    Ok((name, ext))
}
#[cfg(officer_studio)]
#[tauri::command]
pub async fn studio_save(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<Option<String>, String> {
    let header = request
        .headers()
        .get("x-officer-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let (name, ext) = export_name(header)?;
    let bytes = match request.body() {
        InvokeBody::Raw(data) if !data.is_empty() && data.len() <= 512 * 1024 * 1024 => data,
        _ => return Err("저장할 내용이 비어 있거나 512MB를 넘습니다.".into()),
    };
    let suffix = ext.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let ui = app.state::<super::DesktopLanguage>();
        app.dialog()
            .file()
            .set_title(ui.text("창작 파일 저장", "Save project"))
            .set_file_name(name)
            .add_filter(ui.text("창작 파일", "Project file"), &[&suffix])
            .blocking_save_file()
    })
    .await
    .map_err(|_| "저장 창을 열 수 없습니다.")?;
    let Some(file) = picked else { return Ok(None) };
    let mut path = file
        .into_path()
        .map_err(|_| "로컬 저장 폴더를 선택하세요.")?;
    if path.extension().is_none() {
        path.set_extension(&ext);
        if path.exists() {
            return Err("같은 이름의 파일이 있습니다. 다른 이름을 선택하세요.".into());
        }
    }
    if !path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case(&ext))
        || path.is_symlink()
    {
        return Err(format!("원래 형식인 .{ext} 확장자로 저장하세요."));
    }
    // The command is async and the bytes borrow the IPC request. Don't make a second
    // media-sized copy for the disk write.
    super::atomic_write(&path, bytes)?;
    Ok(Some(
        path.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
    ))
}

#[cfg(test)]
pub(crate) fn bench_packs() {
    use std::time::Instant;

    for id in ["photo", "vector", "solid", "material", "cad", "grid"] {
        let file = pack(id).unwrap();
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../vendor/studio")
            .join(file);
        assert!(
            path.is_file(),
            "Install the optional Studio packs to benchmark {id}"
        );
        let mut samples = Vec::new();
        for i in 0..10 {
            let start = Instant::now();
            let bytes = read_pack(&path, id, file).unwrap();
            let micros = start.elapsed().as_micros();
            assert_eq!(
                format!("{:x}", Sha256::digest(&bytes)),
                metadata()["adapted"][id]["wasm"]
            );
            if i > 0 {
                samples.push(micros);
            }
        }
        samples.sort_unstable();
        println!(
            "OFFICER_PACK {id} median_us={} samples_us={samples:?}",
            samples[4]
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn linux_portable_pack_uses_an_absolute_binary_location_and_verifies_its_contents() {
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("compiled/release/estimate-editor");
        let file = pack("cad").unwrap();
        let adjacent = binary.parent().unwrap().join("studio").join(file);
        let installed = dir.path().join("system/studio").join(file);
        let resolve = |exe| linux_pack_path(installed.clone(), exe, file);
        assert_eq!(resolve(Some(&binary)), installed);
        std::fs::create_dir_all(adjacent.parent().unwrap()).unwrap();
        std::fs::write(&adjacent, [0; 32]).unwrap();
        assert_eq!(resolve(None), installed);
        assert_eq!(
            resolve(Some(std::path::Path::new("estimate-editor"))),
            installed
        );
        assert_eq!(resolve(Some(&binary)), adjacent);
        assert!(read_pack(&adjacent, "cad", file).is_err());
        std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
        std::fs::write(&installed, []).unwrap();
        assert_eq!(resolve(Some(&binary)), installed);
        assert!(read_pack(&installed, "cad", file).is_err());
    }

    #[test]
    fn fixed_pack_list() {
        assert!(pack("../settings").is_err());
        assert_eq!(metadata()["adapted"].as_object().unwrap().len(), 17);
        for key in [
            "photo", "cad", "film", "effect", "texture", "sound", "solid", "light", "vector",
            "fig", "design", "ani", "material", "word", "grid", "deck", "pdf",
        ] {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../vendor/studio")
                .join(pack(key).unwrap());
            assert!(metadata()["adapted"][key]["wasm"].is_string());
            if !cfg!(officer_studio) {
                assert!(!path.exists(), "unexpected pack in a document-only build");
                continue;
            }
            assert!(path.metadata().unwrap().len() > 1_000_000);
            let bytes = read_pack(&path, key, pack(key).unwrap()).unwrap();
            assert_eq!(
                format!("{:x}", Sha256::digest(&bytes)),
                metadata()["adapted"][key]["wasm"]
            );
        }
    }
    #[test]
    fn media_suggestions_are_plain_file_names() {
        for name in [
            "../out.png",
            "x.app",
            "../a.pcRaft",
            ".invisible.dxf",
            "unsafe.sh",
            "a\n.obj",
            "C:\\x.mov",
            "name:",
            ".",
            "test",
        ] {
            assert!(export_name(&STANDARD.encode(name)).is_err(), "{name}");
        }
        for name in [
            "제안 영상.fcproj",
            "표지.psd",
            "본체.off3d",
            "사진 (1).PNG",
            "음성.wav",
            "도면.dxf",
        ] {
            assert_eq!(export_name(&STANDARD.encode(name)).unwrap().0, name);
        }
    }
}
