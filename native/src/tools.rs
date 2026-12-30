//! Locate only the resources that belong to the running binary.
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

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

pub fn web_root() -> PathBuf {
    let web = resources().join("web");
    #[cfg(debug_assertions)]
    if !web.exists() {
        return executable().parent().unwrap().join("../panels/web");
    }
    web
}
pub fn packs() -> PathBuf {
    let studio = resources().join("studio");
    #[cfg(debug_assertions)]
    if !studio.exists() {
        return Path::new(env!("CARGO_MANIFEST_DIR")).join("../vendor/studio");
    }
    studio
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

pub fn has_studio() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| packs().join("photo.ofw").is_file())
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

fn launch_solid(
    path: Option<&Path>,
    language: &str,
) -> Result<(std::process::Child, Option<PathBuf>), ModelExit> {
    let mut cmd = Command::new(solid_helper());
    // Do not inherit automation endpoints or data directories from a
    // separate SolidCraft installation when opening a normal user document.
    for key in [
        "SOLIDCRAFT_CONTROL_PORT",
        "SOLIDCRAFT_CONTROL_TOKEN",
        "SOLIDCRAFT_CONTROL_DIR",
        "SOLIDCRAFT_SETTINGS_DIR",
        "SOLIDCRAFT_RECOVERY_DIR",
    ] {
        cmd.env_remove(key);
    }
    cmd.env("FOLIO_LANGUAGE", language);
    // A moved file, directory or symlink to another format is an input
    // error. Never disable the fast path or send that path to another tool.
    let file = path
        .map(Path::canonicalize)
        .transpose()
        .map_err(|_| ModelExit::InvalidInput)?;
    if let Some(path) = file.as_deref() {
        if !path.is_file() || !solid_path(path) {
            return Err(ModelExit::InvalidInput);
        }
        cmd.arg(path);
    }
    let child = cmd.spawn().map_err(|_| ModelExit::Retry)?;
    Ok((child, file))
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ModelExit {
    Closed,
    InvalidInput,
    Retry,
    Failed,
}

pub const MODEL_STATUS: &str = "3D 설계는 별도 창에서 열립니다.";
pub const MODEL_INPUT_ERROR: &str =
    "3D 설계 파일을 열 수 없습니다. 파일 위치와 형식, 접근 권한을 확인하세요.";
pub const MODEL_FAILED: &str =
    "3D 설계 창이 예기치 않게 닫혔습니다. 다시 열어 복구 사본을 확인하세요.";
const STARTUP: Duration = Duration::from_secs(10);

fn outcome(success: bool, elapsed: Duration) -> ModelExit {
    if success {
        // Also covers a successful handoff to an existing modeler.
        ModelExit::Closed
    } else if elapsed < STARTUP {
        ModelExit::Retry
    } else {
        ModelExit::Failed
    }
}

pub fn open_model<T: 'static>(
    path: Option<&Path>,
    cx: &mut gpui::Context<T>,
    opened: fn(&mut T, PathBuf),
) -> gpui::Task<ModelExit> {
    // OS validation of a newly installed binary and network file resolution
    // can both block spawn. Keep them off the window thread on every platform.
    let path = path.map(Path::to_path_buf);
    let executor = cx.background_executor().clone();
    let launch = cx.background_executor().spawn(async move {
        let (child, file) = launch_solid(path.as_deref(), "ko")?;
        let exit = executor.spawn(monitor_model(child, executor.clone()));
        Ok((exit, file))
    });
    cx.spawn(async move |this, cx| {
        let (exit, file) = match launch.await {
            Ok(result) => result,
            Err(reason) => return reason,
        };
        if let Some(file) = file {
            let _ = this.update(cx, |this, cx| {
                opened(this, file);
                cx.notify();
            });
        }
        exit.await
    })
}

async fn monitor_model(
    mut child: std::process::Child,
    executor: gpui::BackgroundExecutor,
) -> ModelExit {
    let start = Instant::now();
    // A model may stay open for hours. Do not occupy a worker waiting for
    // its exit, especially on a machine with only one or two CPU cores.
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return outcome(status.success(), start.elapsed()),
            Err(_) => return outcome(false, start.elapsed()),
            Ok(None) => {
                let ms = if start.elapsed() < STARTUP { 150 } else { 2000 };
                executor.timer(Duration::from_millis(ms)).await;
            }
        }
    }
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
    fn fallback_only_reopens_failed_starts() {
        assert_eq!(outcome(true, Duration::ZERO), ModelExit::Closed);
        assert_eq!(outcome(false, Duration::ZERO), ModelExit::Retry);
        assert_eq!(outcome(false, STARTUP), ModelExit::Failed);
        assert_eq!(outcome(true, STARTUP), ModelExit::Closed);
    }
    #[test]
    fn missing_models_do_not_trigger_the_browser_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let model = dir.path().join("옮긴 설계.solidcraft");
        assert_eq!(
            launch_solid(Some(&model), "ko").unwrap_err(),
            ModelExit::InvalidInput
        );
        std::fs::create_dir(&model).unwrap();
        assert_eq!(
            launch_solid(Some(&model), "ko").unwrap_err(),
            ModelExit::InvalidInput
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
