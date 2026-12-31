//! Native system menu and keyboard actions share the same command handlers.
use super::*;
use gpui::{App, WindowHandle};

#[cfg(not(target_os = "macos"))]
pub(crate) fn install(_: &mut App, _: WindowHandle<Portable>) {}

#[cfg(target_os = "macos")]
pub(crate) fn install(cx: &mut App, window: WindowHandle<Portable>) {
    use gpui::{KeyBinding, Menu, MenuItem, actions};
    macro_rules! commands {
        ($($id:ident:$key:literal),* $(,)?)=>{
            actions!(folio,[$($id),*]);
            cx.bind_keys([$(KeyBinding::new($key,$id,None)),*]);
            $(cx.on_action(move|_:&$id,cx|{
                cx.defer(move|cx|{let _=window.update(cx,|desk,w,cx|desk.menu_key($key,w,cx));});
            });)*
        }
    }
    commands! {
        HomeScreen:"cmd-shift-h",Tools:"cmd-shift-p",NewText:"cmd-n",NewMarkdown:"cmd-t",Open:"cmd-o",Recent:"cmd-shift-o",SimpleOpen:"cmd-alt-o",Commands:"cmd-k",
        SaveFile:"cmd-s",SaveAs:"cmd-shift-s",Print:"cmd-p",Close:"cmd-w",Quit:"cmd-q",
        Undo:"cmd-z",Redo:"cmd-shift-z",Cut:"cmd-x",Copy:"cmd-c",Paste:"cmd-v",SelectAll:"cmd-a",Find:"cmd-f",
        Preview:"cmd-shift-v",Larger:"cmd-=",Smaller:"cmd--",Actual:"cmd-0",
        Next:"ctrl-tab",Previous:"ctrl-shift-tab",
    }
    cx.set_menus([
        Menu::new("Folio").items([MenuItem::action("Folio 종료", Quit)]),
        Menu::new("파일").items([
            MenuItem::action("시작 화면", HomeScreen),
            MenuItem::action("작업 찾기…", Tools),
            MenuItem::separator(),
            MenuItem::action("새 텍스트 파일", NewText),
            MenuItem::action("새 Markdown 문서", NewMarkdown),
            MenuItem::action("열기…", Open),
            MenuItem::action("최근 문서 열기…", Recent),
            MenuItem::action("간편 편집으로 열기…", SimpleOpen),
            MenuItem::separator(),
            MenuItem::action("저장", SaveFile),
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
            MenuItem::action("찾기 및 바꾸기…", Find),
            MenuItem::action("현재 도구 명령 찾기…", Commands),
        ]),
        Menu::new("보기").items([
            MenuItem::action("미리 보기", Preview),
            MenuItem::separator(),
            MenuItem::action("확대", Larger),
            MenuItem::action("축소", Smaller),
            MenuItem::action("기본 크기", Actual),
        ]),
        Menu::new("창").items([
            MenuItem::action("다음 탭", Next),
            MenuItem::action("이전 탭", Previous),
        ]),
    ]);
}
#[cfg(target_os = "macos")]
impl Portable {
    fn menu_key(&mut self, shortcut: &'static str, w: &mut Window, cx: &mut Context<Self>) {
        if self.print_view.is_some() {
            if matches!(shortcut, "cmd-w" | "cmd-q") {
                self.close_preview(w, cx);
            }
            return;
        }
        let event = KeyDownEvent {
            keystroke: gpui::Keystroke::parse(shortcut).unwrap(),
            is_held: false,
            prefer_character_input: false,
        };
        let key = event.keystroke.key.as_str();
        let field = self
            .query
            .as_ref()
            .filter(|f| f.read(cx).focus.is_focused(w))
            .or_else(|| {
                self.replacement
                    .as_ref()
                    .filter(|f| f.read(cx).focus.is_focused(w))
            })
            .or_else(|| self.chooser.as_ref().map(chooser::Chooser::input))
            .or_else(|| self.writing_input(w, cx))
            .or_else(|| self.pane().and_then(|p| p.read(cx).editing()))
            .cloned();
        let clipboard = matches!(key, "x" | "c" | "v" | "a") && !event.keystroke.modifiers.shift;
        if (clipboard || matches!(key, "z" | "y"))
            && let Some(input) = field
        {
            input.update(cx, |e, cx| e.key(&event, w, cx));
            return;
        }
        if clipboard && let Some(input) = self.current() {
            input.update(cx, |e, cx| e.key(&event, w, cx));
            return;
        }
        if (clipboard || matches!(key, "f"))
            && let Some(pane) = self.pane()
        {
            pane.update(cx, |p, cx| p.key(&event, w, cx));
            return;
        }
        self.key(&event, w, cx);
    }
}
