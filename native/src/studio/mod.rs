//! Headless native editing engines. The only window, input system, dialogs and
//! rendering surface live in the shared GPUI workspace.
pub mod api;
mod art;
pub mod exchange;
mod graphics;
mod history;
mod hwp;
mod media;
mod office;
pub use office::print_document;
mod pixels;
pub(crate) use pixels::render_image;
mod solid;
pub(crate) use solid::prepare_home;
pub mod worker;

use crate::{home, tools};
use anyhow::{Result, bail};
use api::Editor;
use std::path::{Path, PathBuf};

pub fn tool_id(name: &str) -> Option<&'static str> {
    home::tools().find(|&id| id == name)
}
pub fn is_tool(id: &str) -> bool {
    tool_id(id).is_some()
}

pub fn for_path(path: &Path) -> Option<&'static str> {
    if tools::solid_path(path) {
        return Some("solid");
    }
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "cadcraft" | "dwg" | "dxf" | "dwt" | "dws" => "cad",
        "svg" | "svgz" | "eps" | "ai" | "cdr" | "vectorcraft" => "vector",
        "figcraft" | "fig" | "sketch" | "penpot" => "fig",
        "designcraft" | "indd" | "idml" => "design",
        "fbatch" => "batch",
        "olight" | "dng" | "cr2" | "cr3" | "nef" | "nrw" | "rw2" | "raf" | "orf" | "arw"
        | "pef" | "srw" | "3fr" | "fff" | "crw" | "erf" | "mrw" => "light",
        "pcraft" | "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tga" | "tif" | "tiff"
        | "ico" | "pnm" | "hdr" | "exr" | "psd" | "psb" | "ora" | "qoi" | "avif" | "heif"
        | "heic" | "jxl" | "xcf" | "kra" | "hif" | "jp2" | "j2k" | "dds" | "xpm" | "iff"
        | "jls" | "pcx" => "photo",
        "tcraft" | "fbx" | "dae" | "abc" => "texture",
        "mcraft" | "mcmat" | "sbs" => "material",
        "ofvideo" | "fcproj" | "fcpkg" | "mp4" | "m4v" | "mov" | "webm" | "mkv" | "avi" | "mxf"
        | "srt" | "vtt" => "film",
        "ofani" | "anicraft" | "fla" | "xfl" => "ani",
        "ofmotion" | "ecproj" | "ecpkg" | "aepx" | "aep" => "effect",
        "ofaudio" | "scraftz" | "scraft" | "wav" | "mp3" | "m4a" | "aac" | "flac" | "ogg"
        | "opus" | "aiff" | "aif" | "mid" | "midi" => "sound",
        "docx" | "dotx" | "doc" | "odt" | "ott" | "fodt" | "rtf" | "html" | "htm" | "wordcraft" => {
            "word"
        }
        "xlsx" | "xls" | "xlsb" | "ods" | "gridcraft" => "grid",
        "pptx" | "ppt" | "odp" | "potx" | "ppsx" | "deckcraft" => "deck",
        "hwp" | "hwpx" => "hwp",
        "pdf" => "pdf",
        _ => return None,
    })
}

/// A mixed selection opens as tabs. Never silently consume a document as an
/// image, overwrite a project, or lose a file in an unsupported drop event.
pub fn can_import_drop(id: &str, files: &[PathBuf]) -> bool {
    !files.is_empty()
        && files.iter().all(|path| {
            let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
                return false;
            };
            let lower = ext.to_ascii_lowercase();
            let ext = lower.as_str();
            let image = || ext != "pcraft" && for_path(path) == Some("photo");
            match id {
                "grid" => {
                    files.len() == 1
                        && matches!(ext, "png" | "jpg" | "jpeg" | "csv" | "tsv" | "txt" | "json")
                }
                "word" | "deck" => matches!(ext, "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp"),
                "photo" => image(),
                "batch" | "light" => {
                    image() || (ext != "olight" && for_path(path) == Some("light"))
                }
                "texture" => {
                    image()
                        || matches!(ext, "mcraft" | "mcmat" | "sbs")
                        || (files.len() == 1
                            && texturecraft_formats::mesh_import::MESH_EXTENSIONS.contains(&ext))
                }
                "material" => image() || matches!(ext, "mcmat" | "sbs"),
                "film" | "ani" | "effect" | "sound" => media::accepts_asset(id, ext),
                _ => false,
            }
        })
}

fn open(id: &str, path: Option<&Path>, recover: bool) -> Result<Box<dyn Editor>> {
    match id {
        "solid" => solid::open(id, path),
        "hwp" => hwp::open(path),
        "photo" | "light" | "texture" | "material" | "batch" => art::open(id, path),
        "film" | "ani" | "effect" | "sound" => {
            if let Some(file) = path.filter(|_| recover) {
                media::restore(id, file)
            } else {
                media::open(id, path)
            }
        }
        "cad" | "vector" | "fig" | "design" => graphics::open(id, path),
        "word" | "grid" | "deck" | "pdf" => office::open(id, path),
        _ => bail!("도구 이름을 확인하세요."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_import_assets_the_active_canvas_can_consume() {
        let drop = |id, files: &[&str]| {
            can_import_drop(id, &files.iter().map(PathBuf::from).collect::<Vec<_>>())
        };
        for (id, name) in [
            ("material", "graph.mcmat"),
            ("texture", "part.GLB"),
            ("light", "IMG.DNG"),
            ("word", "사진.JPEG"),
            ("film", "자막.vtt"),
            ("grid", "data.csv"),
            ("sound", "音.wav"),
        ] {
            assert!(drop(id, &[name]), "{id}: {name}");
        }
        for (id, name) in [
            ("solid", "memo.md"),
            ("deck", "work.pdf"),
            ("word", "new.docx"),
            ("sound", "copy.ofaudio"),
            ("ani", "old.fcproj"),
            ("film", "edit.ofvideo"),
            ("light", "a.olight"),
            ("photo", "sketch.pcraft"),
            ("pdf", "next.pdf"),
        ] {
            assert!(!drop(id, &[name]), "{id}: {name}");
        }
        assert!(!drop("word", &["a.jpg", "b.docx"]));
        assert!(!drop("grid", &["a.csv", "b.csv"]));
        assert!(!drop("texture", &["a.obj", "b.jpg"]));
        assert!(drop("film", &["a.MP4", "자막.srt", "b.wav"]));
        assert!(drop("batch", &["a.NEF", "b.png"]));
    }
    #[test]
    fn associates_every_creative_project_with_its_own_gpui_tab() {
        let registration: serde_json::Value =
            serde_json::from_str(include_str!("../../desktop.json")).unwrap();
        let extensions = registration["fileAssociations"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|entry| entry["ext"].as_array().unwrap().iter())
            .map(|ext| ext.as_str().unwrap())
            .collect::<std::collections::HashSet<_>>();
        for ext in [
            "solidcraft",
            "dxf",
            "dwg",
            "pcraft",
            "olight",
            "fbatch",
            "mcraft",
            "mcmat",
            "sbs",
            "tcraft",
            "vectorcraft",
            "figcraft",
            "designcraft",
            "ofvideo",
            "ofaudio",
            "ofani",
            "ofmotion",
            "deckcraft",
            "pdf",
            "docx",
            "xlsx",
            "pptx",
        ] {
            assert!(extensions.contains(ext), "{ext}");
            assert!(
                for_path(Path::new(&format!("document.{ext}"))).is_some(),
                "{ext}"
            );
        }
    }
    #[test]
    fn routes_project_files_before_import_formats() {
        for (file, id) in [
            ("상자.STP", "solid"),
            ("모형.3mf", "solid"),
            ("도면.DXF", "cad"),
            ("무늬.tcraft", "texture"),
            ("post.figcraft", "fig"),
            ("paper.designcraft", "design"),
            ("logo.svg", "vector"),
            ("편집.ofvideo", "film"),
            ("소리.ofaudio", "sound"),
            ("촬영.NEF", "light"),
            ("새 작업.ofani", "ani"),
            ("삽화.PSD", "photo"),
            ("불꽃.ofmotion", "effect"),
            ("텍스처.mcraft", "material"),
            ("여러 장.fbatch", "batch"),
            ("검토.pdf", "pdf"),
            ("원본.rtf", "word"),
            ("표.ods", "grid"),
            ("쇼.ppsx", "deck"),
        ] {
            assert_eq!(for_path(Path::new(file)), Some(id));
            assert_eq!(tool_id(id), Some(id));
        }
        for file in ["code.asm", "공백", "검토.md", "unknown.abc.zip", "file.cmd"] {
            assert!(for_path(Path::new(file)).is_none());
        }
    }
}
