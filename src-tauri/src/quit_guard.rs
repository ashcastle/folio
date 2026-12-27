//! AppKit sends a normal system Quit (including the Dock) directly to the
//! application delegate. Tao's window-close event arrives too late for that path.
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{ffi, sel, MainThreadMarker, ProtocolType};
use objc2_app_kit::{NSApplication, NSApplicationDelegate, NSApplicationTerminateReply as Reply};
use std::cell::OnceCell;
use tauri::Manager;

thread_local! {
    // NSApplicationDelegate methods and Tauri setup both run on the main thread.
    static APPLICATION: OnceCell<tauri::AppHandle> = const { OnceCell::new() };
}

type QuitHandler = extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply;

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> Reply {
    let window = APPLICATION
        .try_with(|slot| slot.get()?.get_webview_window("main"))
        .ok()
        .flatten();
    let Some(window) = window else {
        // The approved flow already destroyed the last window.
        return Reply::TerminateNow;
    };
    // Decline this synchronous request. The same asynchronous review as Cmd+Q
    // will destroy the main window on approval, or leave it intact on cancel.
    super::request_mac_quit(&window);
    Reply::TerminateCancel
}

fn add_callback(class: &AnyClass) -> Result<bool, &'static str> {
    let selector = sel!(applicationShouldTerminate:);
    if class.instance_method(selector).is_some() {
        // Never replace a delegate implementation supplied by the runtime.
        return Ok(false);
    }
    let protocol =
        <dyn NSApplicationDelegate>::protocol().ok_or("Missing app delegate protocol")?;
    // SAFETY: the protocol and selector come from the linked AppKit framework.
    // The delegate method is optional and is an instance method.
    let description =
        unsafe { ffi::protocol_getMethodDescription(protocol, selector, Bool::NO, Bool::YES) };
    if description.name != Some(selector) || description.types.is_null() {
        return Err("Missing applicationShouldTerminate: signature");
    }
    // SAFETY: QuitHandler is the AppKit signature including self and _cmd.
    // The runtime takes an erased IMP. It keeps the original type encoding.
    // class_addMethod only adds an absent selector to this app's delegate.
    let added = unsafe {
        ffi::class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            selector,
            std::mem::transmute::<QuitHandler, Imp>(should_terminate),
            description.types,
        )
    };
    Ok(added.as_bool())
}

pub fn install(handle: &tauri::AppHandle) -> Result<(), &'static str> {
    let mtm = MainThreadMarker::new().ok_or("Expected app setup on the main thread")?;
    let app = NSApplication::sharedApplication(mtm);
    let delegate = app.delegate().ok_or("Missing app delegate")?;
    let object: &AnyObject = delegate.as_ref();
    let class = object.class();
    if class.name() != c"TaoAppDelegateParent" {
        // Do not modify a system class or another host's delegate.
        return Ok(());
    }
    APPLICATION.with(|slot| {
        slot.get_or_init(|| handle.clone());
    });
    add_callback(class)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::runtime::ClassBuilder;
    use objc2::ClassType;
    use objc2_foundation::NSObject;

    #[test]
    fn adds_the_system_quit_selector_once_without_replacing_an_existing_handler() {
        let class = ClassBuilder::new(c"FolioQuitTestDelegate", NSObject::class())
            .unwrap()
            .register();
        assert_eq!(add_callback(class), Ok(true));
        let selector = sel!(applicationShouldTerminate:);
        let first = class.instance_method(selector).unwrap().implementation();
        assert_eq!(add_callback(class), Ok(false));
        let second = class.instance_method(selector).unwrap().implementation();
        assert!(std::ptr::fn_addr_eq(first, second));
    }
}
