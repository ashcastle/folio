use crate::{appkit::Edit, desk::Desk, document::Kind};
use gpui::{App, KeyBinding, Menu, MenuItem, NativeView, WindowHandle, actions};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Op {
    Home,
    Tool(&'static str),
    DropWorkspace,
    New(Kind),
    Open,
    Save,
    SaveAs,
    Print,
    Close,
    Quit,
    Edit(Edit),
    Switch(isize),
    Tab(usize),
    Drop(usize),
    Row(usize),
    Step(i8),
    Zoom(i8),
    Preview,
    Outline,
    Emphasis(bool),
    Table,
    ShowMenu(usize),
    Dismiss,
    Minimize,
    Maximize,
    Info,
    Reveal,
    Compatibility,
}

macro_rules! commands{
    ($($action:ident:$key:literal=>$op:expr),+$(,)?)=>{
        actions!(folio,[$($action),*]);
        pub fn install(cx:&mut App,handle:WindowHandle<Desk>){
            cx.bind_keys([$(KeyBinding::new($key,$action,None)),*]);
            $(cx.on_action(move |_: &$action,cx|{
                cx.defer(move|cx|{let _=handle.update(cx,|desk,window,cx|desk.run($op,window,cx));});
            });)*
            menus(cx);
        }
        pub fn reserve(view:&NativeView){
            $(view.reserve_action::<$action>();)*
        }
    }
}

commands!(
    HomeScreen:"cmd-shift-h"=>Op::Home,Tools:"cmd-shift-p"=>Op::Tool("chooser"),
    NewText:"cmd-n"=>Op::New(Kind::Text),NewTab:"cmd-t"=>Op::New(Kind::Markdown),
    Open:"cmd-o"=>Op::Open,Save:"cmd-s"=>Op::Save,SaveAs:"cmd-shift-s"=>Op::SaveAs,
    Print:"cmd-p"=>Op::Print,Close:"cmd-w"=>Op::Close,Quit:"cmd-q"=>Op::Quit,
    Previous:"ctrl-shift-tab"=>Op::Switch(-1),Next:"ctrl-tab"=>Op::Switch(1),
    Preview:"cmd-shift-v"=>Op::Preview,Outline:"cmd-shift-l"=>Op::Outline,
    Larger:"cmd-="=>Op::Zoom(1),Smaller:"cmd--"=>Op::Zoom(-1),ActualSize:"cmd-0"=>Op::Zoom(0),
    Bold:"cmd-b"=>Op::Emphasis(true),Italic:"cmd-i"=>Op::Emphasis(false),
    PreviousItem:"cmd-alt-up"=>Op::Step(-1),NextItem:"cmd-alt-down"=>Op::Step(1),
    MenuBar:"f10"=>Op::ShowMenu(0),Info:"cmd-,"=>Op::Info,
);

// Leave IME and ordinary editor shortcuts to the focused AppKit responder.
// Cocoa's find bar, in particular, must be able to receive its own paste.
actions!(folio_text, [Undo, Redo, Cut, Copy, Paste, SelectAll, Find]);
pub fn edit_keys(cx: &mut App, handle: WindowHandle<Desk>) {
    macro_rules! bind {
        ($action:ident,$key:literal,$edit:ident) => {
            cx.bind_keys([KeyBinding::new($key, $action, None)]);
            cx.on_action(move |_: &$action, cx| {
                cx.defer(move |cx| {
                    let _ = handle.update(cx, |desk, window, cx| {
                        desk.run(Op::Edit(Edit::$edit), window, cx)
                    });
                });
            });
        };
    }
    bind!(Undo, "cmd-z", Undo);
    bind!(Redo, "cmd-shift-z", Redo);
    bind!(Cut, "cmd-x", Cut);
    bind!(Copy, "cmd-c", Copy);
    bind!(Paste, "cmd-v", Paste);
    bind!(SelectAll, "cmd-a", All);
    bind!(Find, "cmd-f", Find);
}
fn menus(cx: &mut App) {
    cx.set_menus([
        Menu::new("Folio").items([
            MenuItem::action("Folio 정보", Info),
            MenuItem::separator(),
            MenuItem::action("Folio 종료", Quit),
        ]),
        Menu::new("파일").items([
            MenuItem::action("시작 화면", HomeScreen),
            MenuItem::action("창작 도구", Tools),
            MenuItem::action("새 텍스트 파일", NewText),
            MenuItem::action("새 Markdown 문서", NewTab),
            MenuItem::action("열기…", Open),
            MenuItem::separator(),
            MenuItem::action("저장", Save),
            MenuItem::action("다른 이름으로 저장…", SaveAs),
            MenuItem::action("인쇄…", Print),
            MenuItem::separator(),
            MenuItem::action("현재 탭 닫기", Close),
        ]),
        Menu::new("편집").items([
            MenuItem::action("실행 취소", Undo),
            MenuItem::action("다시 실행", Redo),
            MenuItem::separator(),
            MenuItem::action("잘라내기", Cut),
            MenuItem::action("복사", Copy),
            MenuItem::action("붙여넣기", Paste),
            MenuItem::action("전체 선택", SelectAll),
            MenuItem::separator(),
            MenuItem::action("찾기…", Find),
        ]),
        Menu::new("보기").items([
            MenuItem::action("미리 보기", Preview),
            MenuItem::action("문서 탐색", Outline),
            MenuItem::separator(),
            MenuItem::action("확대", Larger),
            MenuItem::action("축소", Smaller),
            MenuItem::action("기본 크기", ActualSize),
        ]),
        Menu::new("창").items([
            MenuItem::action("다음 탭", Next),
            MenuItem::action("이전 탭", Previous),
            MenuItem::separator(),
            MenuItem::action("다음 항목", NextItem),
            MenuItem::action("이전 항목", PreviousItem),
        ]),
    ]);
}

// Editor-specific shortcuts (including Cmd+S) belong to the active engine.
pub fn reserve_workspace(view: &NativeView) {
    view.reserve_action::<Quit>();
    view.reserve_action::<HomeScreen>();
    view.reserve_action::<Next>();
    view.reserve_action::<Previous>();
}
