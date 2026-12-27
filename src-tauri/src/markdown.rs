use base64::{engine::general_purpose::STANDARD, Engine};
use std::fs;
use std::path::{Component, Path};

pub fn read_image(document: &Path, href: &str) -> Result<String, String> {
    if href.len() > 4096 || href.contains(['?', '#', '\\', ':', '\0']) {
        return Err("그림 경로가 올바르지 않습니다.".into());
    }
    // URL decoding is handled before this function; never accept absolute paths.
    let relative = Path::new(href);
    if relative.is_absolute()
        || relative.components().any(|part| {
            matches!(
                part,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err("Markdown과 같은 폴더 안의 그림만 읽습니다.".into());
    }
    let root = document
        .parent()
        .ok_or("Markdown 폴더가 없습니다.")?
        .canonicalize()
        .map_err(|_| "Markdown 폴더를 읽을 수 없습니다.")?;
    let path = root
        .join(relative)
        .canonicalize()
        .map_err(|_| "그림 파일을 찾을 수 없습니다.")?;
    if !path.starts_with(&root) {
        return Err("그림이 Markdown 폴더 밖을 가리킵니다.".into());
    }
    let size = fs::metadata(&path)
        .map_err(|_| "그림을 읽을 수 없습니다.")?
        .len();
    if size > 4 * 1024 * 1024 {
        return Err("4 MB 이하의 그림만 미리봅니다.".into());
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    fs::File::open(&path)
        .map_err(|_| "그림을 열 수 없습니다.")?
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "그림을 읽을 수 없습니다.")?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("그림이 너무 큽니다.".into());
    }
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else {
        return Err("PNG, JPEG, GIF, WebP 그림만 미리봅니다.".into());
    };
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn image_paths_stay_inside_the_selected_document_folder() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("readme.md");
        fs::write(&path, b"# test").unwrap();
        fs::write(d.path().join("stamp.png"), b"\x89PNG\r\n\x1a\nfixture").unwrap();
        assert!(read_image(&path, "stamp.png")
            .unwrap()
            .starts_with("data:image/png;base64,"));
        for bad in [
            "../stamp.png",
            "/etc/passwd",
            "https://example.com/x.png",
            "stamp.png?x",
            "stamp.png#x",
        ] {
            assert!(read_image(&path, bad).is_err());
        }
        fs::write(d.path().join("script.svg"), b"<svg/>").unwrap();
        assert!(read_image(&path, "script.svg").is_err());
    }
    #[test]
    #[cfg(unix)]
    fn symlink_cannot_escape_the_document_folder() {
        let outer = tempfile::tempdir().unwrap();
        let inner = tempfile::tempdir().unwrap();
        let img = outer.path().join("image.png");
        fs::write(&img, b"\x89PNG\r\n\x1a\n").unwrap();
        std::os::unix::fs::symlink(img, inner.path().join("escape.png")).unwrap();
        assert!(read_image(&inner.path().join("test.md"), "escape.png").is_err());
    }
}
