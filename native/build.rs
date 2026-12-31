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

// PdfCraft's build script only sets up delay loading for its own executables.
// The host must do the same. A system without the optional print components
// must still be able to edit documents and open a 3D tab.
fn windows_print_imports() {
    let target = std::env::var("TARGET").unwrap();
    let libraries: [(&str, &[&str]); 2] = [
        ("windows.data.pdf", &["PdfCreateRenderer"]),
        (
            "prntvpt",
            &[
                "PTCloseProvider",
                "PTConvertDevModeToPrintTicket",
                "PTConvertPrintTicketToDevMode",
                "PTGetPrintCapabilities",
                "PTGetPrintDeviceCapabilities",
                "PTGetPrintDeviceResources",
                "PTMergeAndValidatePrintTicket",
                "PTOpenProvider",
                "PTOpenProviderEx",
                "PTQuerySchemaVersionSupport",
                "PTReleaseMemory",
            ],
        ),
    ];
    if target.ends_with("-msvc") {
        for (name, _) in libraries {
            println!("cargo:rustc-link-arg=/DELAYLOAD:{name}.dll");
        }
        println!("cargo:rustc-link-arg=delayimp.lib");
    } else if target.ends_with("-gnullvm") {
        for (name, _) in libraries {
            println!("cargo:rustc-link-arg=-Wl,--delayload={name}.dll");
        }
        println!("cargo:rustc-link-arg=-ldelayimp");
    } else {
        // GNU ld sees these tiny delay archives before the Rust dependency
        // that calls the print APIs. Keep the thunks even when the host has
        // no direct references, or the later raw-dylib imports win.
        use std::process::Command;
        let out = std::env::var("OUT_DIR").unwrap();
        println!("cargo:rerun-if-env-changed=DLLTOOL");
        let tool = std::env::var_os("DLLTOOL").unwrap_or_else(|| {
            if cfg!(windows) {
                "dlltool".into()
            } else {
                "x86_64-w64-mingw32-dlltool".into()
            }
        });
        println!("cargo:rustc-link-search=native={out}");
        for (name, exports) in libraries {
            let library = format!("folio_delay_{}", name.replace('.', "_"));
            let def = format!("{library}.def");
            std::fs::write(
                std::path::Path::new(&out).join(&def),
                format!("LIBRARY {name}.dll\nEXPORTS\n{}\n", exports.join("\n")),
            )
            .unwrap();
            let result = Command::new(&tool)
                .current_dir(&out)
                .args(["-d", &def, "--output-delaylib", &format!("lib{library}.a")])
                .status()
                .expect("MinGW-w64 dlltool is required for the Windows GNU build");
            assert!(result.success(), "dlltool failed for {name}.dll");
            println!("cargo:rustc-link-lib=static:+whole-archive={library}");
        }
    }
}

#[path = "src/portable/language_build.rs"]
mod language_build;

#[path = "art/toolbar.rs"]
mod toolbar;

fn main() {
    toolbar::build();
    language_build::build();
    println!("cargo:rustc-check-cfg=cfg(folio_tauri)");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        windows_resources();
        windows_print_imports();
    }
}
