#[path = "../engines/studio/compatibility/build.rs"]
mod studio;

fn windows_resources() {
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.ico");
    println!("cargo:rerun-if-changed=../package.json");
    let package: serde_json::Value = serde_json::from_str(include_str!("../package.json")).unwrap();
    let build = package["desktopBuild"].as_str().unwrap();
    let (date, revision) = build.split_once('.').unwrap();
    assert!(date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()));
    let revision: u16 = revision.parse().unwrap();
    let number = format!(
        "{},{},{},{}",
        &date[..4],
        date[4..6].parse::<u16>().unwrap(),
        date[6..].parse::<u16>().unwrap(),
        revision
    );
    let rc = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("folio.rc");
    // llvm-rc resolves ICON relative to its preprocessed file in OUT_DIR.
    // /I applies only to the preprocessor, unlike windres' -I.
    let icon = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../src-tauri/icons/icon.ico")
        .to_string_lossy()
        .replace('\\', "/");
    // GPUI's Windows platform looks up icon resource 1 in the process module.
    std::fs::write(
        &rc,
        format!(
            r#"
1 ICON "{icon}"
1 VERSIONINFO
FILEVERSION {number}
PRODUCTVERSION {number}
FILEOS 0x40004
FILETYPE 0x1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "FileDescription", "Folio"
      VALUE "FileVersion", "{build}"
      VALUE "InternalName", "folio-desktop"
      VALUE "OriginalFilename", "folio-desktop.exe"
      VALUE "ProductName", "Folio"
      VALUE "ProductVersion", "{build}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#
        ),
    )
    .unwrap();
    embed_resource::compile_for(rc, ["folio-desktop"], embed_resource::NONE)
        .manifest_required()
        .expect("Folio icon and version resources");
}

fn main() {
    studio::select_manifest();
    println!("cargo:rustc-check-cfg=cfg(macos_ui)");
    println!("cargo:rustc-check-cfg=cfg(folio_tauri)");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rustc-cfg=folio_linux_decoder");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        windows_resources();
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos")
        || std::env::var_os("CARGO_FEATURE_PORTABLE_CHECK").is_some()
    {
        return;
    }
    println!("cargo:rustc-cfg=macos_ui");
    println!("cargo:rerun-if-changed=src/workspace.m");
    println!("cargo:rerun-if-changed=src/panel_export.m");
    println!("cargo:rerun-if-changed=src/panel_export.h");
    let mut native = cc::Build::new();
    if std::env::var_os("CARGO_FEATURE_VISUAL_TESTS").is_some() {
        native.define("FOLIO_VISUAL_TESTS", None);
    }
    native
        .file("src/workspace.m")
        .file("src/panel_export.m")
        .flag("-fobjc-arc")
        .flag("-fblocks")
        .compile("folio_workspace");
    println!("cargo:rustc-link-lib=framework=WebKit");
}
