"""Keep a complete command surface on demand, hidden on launch.

An unprivileged flag per WASM instance controls rendering. It cannot trigger
commands, change serialized data, or enable any of the disabled desktop APIs.
"""
from pathlib import Path

name = Path(adapter).stem
client = repo / "src" if name == "ani" else repo / ("apps/" + name + "craft-web/src")
entry = client / ("main.rs" if (client / "main.rs").exists() else "lib.rs")
library = entry if name == "ani" else ui / "lib.rs"
with library.open("a") as out:
    out.write("""
// The host button is outside the web canvas. No pointer or resize event
// necessarily reaches eframe when the view changes.
std::thread_local! {
    static FOLIO_MENUS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static FOLIO_VIEW: std::cell::OnceCell<egui::Context> = const { std::cell::OnceCell::new() };
}
pub fn folio_menus(ctx:&egui::Context) -> bool {
    FOLIO_VIEW.with(|slot|{slot.get_or_init(||ctx.clone());});
    FOLIO_MENUS.with(|flag|flag.get())
}
pub fn folio_set_menus(enabled: bool) {
    FOLIO_MENUS.with(|flag|flag.set(enabled));
    FOLIO_VIEW.with(|slot|if let Some(ctx)=slot.get(){ctx.request_repaint();});
}
""")
prefix = "crate" if name == "ani" else name + "craft_ui_egui"
with entry.open("a") as out:
    out.write("""
#[wasm_bindgen::prelude::wasm_bindgen(js_name = folioShowMenus)]
pub fn folio_show_menus(enabled: bool) {
    PREFIX::folio_set_menus(enabled);
}
""".replace("PREFIX", prefix))
