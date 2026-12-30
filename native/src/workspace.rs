//! The GPUI shell owns the window and documents. Instantiate an isolated
//! WebKit surface only for tools which still use the web editor engines.
use crate::{actions, appkit};
use anyhow::{Context, Result, ensure};
use gpui::{App, NativeView, Window};
use objc2::rc::Retained;
use objc2_app_kit::NSView;
use objc2_foundation::NSString;
use std::{
    ffi::{CStr, c_char},
    path::Path,
    ptr,
    time::Instant,
};

#[path = "../../engines/studio/reader.rs"]
mod reader;

unsafe extern "C" {
    fn folio_workspace(root: &NSString) -> *mut NSView;
    fn folio_send(view: &NSView, action: &NSString, path: *const NSString);
    fn folio_event(view: &NSView) -> i32;
    #[cfg(feature = "visual-tests")]
    fn folio_probe(view: &NSView, script: &NSString);
    #[cfg(feature = "visual-tests")]
    fn folio_probe_succeeded(view: &NSView) -> i32;
}

use crate::tools::{packs, web_root};

// A background scheme task owns the reader until completion or cancellation.
// Read directly into the next WebKit buffer rather than retaining all WASM bytes.
struct Module(Box<dyn std::io::Read + Send>);

#[unsafe(no_mangle)]
unsafe extern "C" fn folio_module(name: *const c_char, len: *mut usize) -> *mut Module {
    let begin = Instant::now();
    let result = std::panic::catch_unwind(|| {
        // SAFETY: the bridge supplies a non-null NUL-terminated UTF-8 string.
        let id = unsafe { CStr::from_ptr(name) }.to_str().ok()?;
        let file = reader::pack(id).ok()?;
        let pack = reader::verified_pack(&packs().join(file), id, file).ok()?;
        let body = pack.into_reader().ok()?;
        if cfg!(debug_assertions) {
            eprintln!(
                "Studio {id}: verified, first block ready in {:?}",
                begin.elapsed()
            );
        }
        Some(body)
    });
    match result {
        Ok(Some((size, input))) => {
            // SAFETY: the caller provides writable storage for the returned length.
            unsafe { *len = size };
            Box::into_raw(Box::new(Module(input)))
        }
        _ => ptr::null_mut(),
    }
}

#[unsafe(no_mangle)]
unsafe extern "C" fn folio_read_module(module: *mut Module, dest: *mut u8, len: usize) -> usize {
    // A failed reader is discarded, never resumed.
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        // SAFETY: one serial task owns the live reader and an exclusive
        // NSMutableData buffer of the requested size for the entire call.
        let (input, bytes) = unsafe { (&mut *module, std::slice::from_raw_parts_mut(dest, len)) };
        input.0.read(bytes).unwrap_or(0)
    }))
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
unsafe extern "C" fn folio_release_module(module: *mut Module) {
    // SAFETY: the task calls this exactly once on its non-null reader.
    unsafe { drop(Box::from_raw(module)) }
}

pub struct Workspace {
    pub view: NativeView,
    surface: Retained<NSView>,
}

impl Workspace {
    pub fn new(w: &mut Window, cx: &mut App) -> Result<Self> {
        let root = web_root();
        ensure!(
            root.join("index.html").is_file(),
            "편집기 리소스를 찾을 수 없습니다. 앱을 다시 빌드하세요."
        );
        let url = NSString::from_str(root.to_str().context("잘못된 편집기 경로입니다.")?);
        // SAFETY: called on the AppKit main thread, returning a +1 WKWebView.
        let surface = unsafe { Retained::from_raw(folio_workspace(&url)) }
            .context("편집기 화면을 만들 수 없습니다.")?;
        let view = appkit::attach(&surface, w, cx)?;
        actions::reserve_workspace(&view);
        Ok(Self { view, surface })
    }
    pub fn send(&self, command: &str, path: Option<&Path>) {
        let path = path.and_then(Path::to_str).map(NSString::from_str);
        // SAFETY: the bridge copies/retains its arguments on this main-thread call.
        unsafe {
            folio_send(
                &self.surface,
                &NSString::from_str(command),
                path.as_deref().map_or(ptr::null(), ptr::from_ref),
            )
        }
    }
    pub fn event(&self) -> i32 {
        // SAFETY: this workspace owns the live WKWebView until after the call.
        unsafe { folio_event(&self.surface) }
    }
    #[cfg(feature = "visual-tests")]
    pub fn probe_succeeded(&self) -> bool {
        // SAFETY: test-only state on the retained main-thread view.
        unsafe { folio_probe_succeeded(&self.surface) != 0 }
    }
    #[cfg(feature = "visual-tests")]
    pub fn probe(&self, script: &str) {
        // SAFETY: test-only code evaluated in this workspace on the main thread.
        unsafe { folio_probe(&self.surface, &NSString::from_str(script)) }
    }
}
