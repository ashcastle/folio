//! Locate only the resources that belong to the running binary.
use std::path::{Path, PathBuf};

fn executable() -> PathBuf {
    std::env::current_exe().expect("Folio 실행 파일 위치를 확인할 수 없습니다.")
}

fn resources() -> PathBuf {
    let executable = executable();
    let dir = executable.parent().expect("Folio 실행 파일 경로");
    #[cfg(target_os = "macos")]
    if dir.ends_with("Contents/MacOS") {
        return dir.parent().unwrap().join("Resources");
    }
    dir.join("resources")
}

pub(crate) fn read_font(path: &Path) -> Option<Vec<u8>> {
    use std::{fs::File, io::Read};
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../../public/pdfjs/fonts/conversion.json")).ok()?;
    let mut data = Vec::new();
    File::open(path)
        .ok()?
        .take(16 * 1024 * 1024)
        .read_to_end(&mut data)
        .ok()?;
    use sha2::{Digest, Sha256};
    let digest: String = Sha256::digest(&data)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    (digest == manifest["output_sha256"].as_str()?).then_some(data)
}

pub fn font_path() -> PathBuf {
    let font = resources().join("fonts/FolioSans-Regular.ttf");
    #[cfg(any(debug_assertions, test))]
    if !font.is_file() {
        return Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../public/pdfjs/fonts/FolioSans-Regular.ttf");
    }
    font
}

#[cfg(target_os = "macos")]
fn bundled_modeler(exe: &Path) -> Option<PathBuf> {
    let bin = exe.parent().filter(|p| p.ends_with("Contents/MacOS"))?;
    Some(
        bin.parent()?
            .join("Helpers/Folio 3D.app/Contents/MacOS/folio-solid"),
    )
}

pub fn solid_helper() -> PathBuf {
    let name = if cfg!(windows) {
        "folio-solid.exe"
    } else {
        "folio-solid"
    };
    let executable = executable();
    #[cfg(target_os = "macos")]
    if let Some(helper) = bundled_modeler(&executable) {
        return helper;
    }
    #[cfg(debug_assertions)]
    if !resources().exists() {
        return executable
            .parent()
            .unwrap()
            .join("../solid/release")
            .join(name);
    }
    executable.with_file_name(name)
}

pub fn solid_path(path: &Path) -> bool {
    let extension = |p: &Path| {
        p.extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    let ext = extension(path);
    if !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_digit()) {
        return path
            .file_stem()
            .is_some_and(|stem| matches!(extension(Path::new(stem)).as_str(), "prt" | "asm"));
    }
    matches!(
        ext.as_str(),
        "sc" | "solidcraft"
            | "scprt"
            | "scasm"
            | "scdwg"
            | "step"
            | "stp"
            | "iges"
            | "igs"
            | "obj"
            | "stl"
            | "3mf"
            | "gltf"
            | "glb"
            | "ply"
            | "fcstd"
            | "3dm"
            | "prt"
            | "kicad_pcb"
            | "kicad_pro"
            | "osd"
            | "usd"
            | "usda"
            | "usdc"
            | "usdz"
            | "pcd"
            | "e57"
            | "pts"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    #[test]
    fn bundled_modeler_moves_with_the_gpui_host() {
        let contents = Path::new("/Volumes/한글 경로/Folio.app/Contents");
        assert_eq!(
            bundled_modeler(&contents.join("MacOS/folio-desktop")),
            Some(contents.join("Helpers/Folio 3D.app/Contents/MacOS/folio-solid"))
        );
        assert_eq!(
            bundled_modeler(Path::new("target/debug/folio-desktop")),
            None
        );
    }

    #[test]
    fn routes_models_without_stealing_drawings_or_assembly_source() {
        for name in [
            "설계.STEP",
            "print.stl",
            "box.sc",
            "model.Obj",
            "file.3mf",
            "body.scprt",
            "rev.PRT.1",
            "top.asm.12",
            "기판.kicad_pcb",
        ] {
            assert!(solid_path(Path::new(name)), "{name}");
        }
        for name in [
            "file.svg",
            "drawing.dxf",
            "project.sc.zip",
            ".sc",
            "document",
            "code.asm",
            "draft.1",
            "input.xml",
            "rev.prt.x",
        ] {
            assert!(!solid_path(Path::new(name)), "{name}");
        }
    }
}
