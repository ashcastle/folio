// Shared by the desktop and mobile build scripts. Bind the binary to one
// reviewed manifest. Runtime verification still checks the entire digest.
// Keep the shortcut in sync with scripts/studio-variants.mjs.
pub fn select_manifest() {
    println!("cargo:rustc-check-cfg=cfg(studio_beta_one)");
    println!("cargo:rustc-check-cfg=cfg(folio_linux_decoder)");
    println!("cargo:rerun-if-changed=../vendor/studio");
    println!("cargo:rerun-if-changed=../vendor/studio.json");
    if std::fs::metadata("../vendor/studio/solid.ofw")
        .is_ok_and(|m| m.is_file() && m.len() == 70_115_351)
    {
        println!("cargo:rustc-cfg=studio_beta_one");
    }
}
