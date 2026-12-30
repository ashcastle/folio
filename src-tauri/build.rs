#[path = "../engines/studio/compatibility/build.rs"]
mod studio;

fn main() {
    studio::select_manifest();
    println!("cargo:rustc-check-cfg=cfg(folio_tauri)");
    println!("cargo:rustc-cfg=folio_tauri");
    // The desktop launcher links the rlib. The cdylib is for mobile and
    // exposes no Windows ABI. MinGW otherwise auto-exports Rust internals
    // in debug builds and can overflow the PE export table.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        println!("cargo:rustc-link-arg-cdylib=-Wl,--exclude-all-symbols");
    }
    println!("cargo:rustc-check-cfg=cfg(officer_studio)");
    let mut packs = 0;
    for entry in std::fs::read_dir("../vendor/studio").expect("Studio resource directory") {
        let entry = entry.expect("Studio resource");
        if entry.path().extension().is_some_and(|ext| ext == "ofw") {
            assert!(entry.file_type().unwrap().is_file(), "Invalid Studio pack");
            packs += 1;
        }
    }
    assert!(
        matches!(packs, 0 | 17),
        "Incomplete Studio packs. Run npm run studio:install"
    );
    if packs == 17 && std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("android") {
        println!("cargo:rustc-cfg=officer_studio");
    }
    tauri_build::build()
}
