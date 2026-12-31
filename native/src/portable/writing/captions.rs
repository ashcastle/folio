//! Only product strings are translated. Worker errors remain canonical until
//! they reach the panel, where the UI thread knows the selected language.
use crate::portable::language;
use std::{collections::HashMap, sync::OnceLock};

pub(super) fn caption(text: &str) -> &str {
    if !language::english() || text.is_ascii() {
        return text;
    }
    static MAP: OnceLock<HashMap<&str, &str>> = OnceLock::new();
    MAP.get_or_init(|| TEXT.lines().filter_map(|row| row.split_once('=')).collect())
        .get(text)
        .copied()
        .unwrap_or_else(|| language::tr(text))
}

pub(super) fn notice(text: &str) -> String {
    if language::english()
        && let Some(status) = text
            .strip_prefix("AI 요청이 실패했습니다 (HTTP ")
            .and_then(|s| s.strip_suffix("). 모델과 연결 설정을 확인하세요."))
        && status.len() == 3
        && status.bytes().all(|b| b.is_ascii_digit())
    {
        return format!("Request failed (HTTP {status}). Check the model and connection settings.");
    }
    caption(text).into()
}

const TEXT: &str = r#"
AI 연결 설정=AI connections
설정 적용=Use settings
연결 해제=Disconnect
AI 연결 해제됨=No AI connection
AI 연결 설정 · 글쓰기 패널을 닫으면 초기화됩니다.=Connection settings reset when you close the writing panel.
로컬 서버 · 127.0.0.1 포트=Local server port on 127.0.0.1
이 컴퓨터의 신뢰하는 서버만 사용하세요. 서버가 외부로 요청을 전달할 수 있습니다.=Use only a trusted server on this computer. It may forward requests to an external service.
모델 ID · 비우면 CLI 기본 모델=Model ID · Leave blank for the CLI default
모델 ID=Model ID
로컬 모델 목록을 불러오는 중…=Loading local models…
로컬 모델 목록 조회=List local models
API 키 · 연결을 설정할 때마다 새로 입력하세요.=API key · Enter it each time you set up a connection.
키는 선택한 서비스에만 전송하며 파일에 저장하지 않습니다.=Your key goes only to the selected service. Folio never saves it to a file.
OpenRouter가 모델 제공자에게 요청을 전달합니다. auto는 제공자를 자동 선택합니다.=OpenRouter forwards your request to the model provider. With auto, OpenRouter chooses the provider.
설정만으로 요청을 보내지 않습니다. 글은 전송 버튼을 누를 때만 보냅니다.=Changing settings sends no requests. Your text is sent only when you click Send.
OpenAI · 기존 CLI 로그인=OpenAI · Current CLI sign-in
CLI 기본 모델=CLI default model
닫기=Close
취소=Cancel
다음=Next
선택한 텍스트=Selected text
문서 전체=Entire document
현재 항목 전체=Entire current item
현재 항목=Current item
직접 입력=Type or paste
전송을 누르면 아래 요청과 원문만 보냅니다. 제안은 검토 후 직접 적용하세요.=Send shares only the request and source text below. Review the suggestion before applying it yourself.
요청=Request
원문=Source
바이트=bytes
다듬기=Polish
요약=Summarize
영어로 번역=Translate to English
뜻과 서식을 유지하면서 맞춤법을 고치고 문장을 자연스럽게 다듬어 주세요.=Correct spelling and improve the wording while preserving the meaning and formatting.
원문에 나온 사실만 사용해 핵심을 세 문장으로 요약해 주세요.=Summarize the main points in three sentences using only facts from the source.
문단과 서식을 유지하며 자연스러운 영어로 번역해 주세요.=Translate into natural English, preserving paragraphs and formatting.
여기에 원문을 입력하거나 붙여넣으세요.=Type or paste your source text here.
원문을 비워 두면 요청에 따라 새 글을 씁니다.=Leave the source blank to draft new text from your request.
(비어 있음)=(Empty)
Codex로 전송=Send to Codex
요청 전송=Send request
제안 작성 중…  최대 2분=Drafting a suggestion… Allow up to 2 minutes.
요청 취소=Cancel request
변경 제안=Suggestion
제안 복사=Copy suggestion
현재 페이지에 텍스트를 추가할까요?=Add text to the current page?
새 문자 레이어를 추가할까요?=Add a new text layer?
현재 위치에 붙여넣을까요? 선택한 내용은 바뀔 수 있습니다.=Paste here? This may replace your selection.
지정한 커서 위치에 제안을 삽입할까요?=Insert the suggestion at the selected cursor position?
돌아가기=Back
삽입 확인=Confirm insert
다시 편집=Edit request
선택 바꾸기=Replace selection
전체 바꾸기=Replace all
문서에 삽입…=Insert into document…
원문이나 선택 위치가 바뀌었습니다. 내용을 다시 선택하세요.=The source or selection changed. Select the text again.
글자 입력을 완료하세요.=Finish composing the text first.
문서에서 원하는 부분을 먼저 선택하세요.=Select text in the document first.
선택을 해제하고 글을 넣을 위치를 클릭하세요.=Clear the selection and click where you want to insert the text.
원문이 200 KB를 넘습니다. 더 짧은 부분을 선택하세요.=The source exceeds 200 KB. Select a shorter passage.
읽기 전용 항목입니다. 제안을 복사해 사용하세요.=This item is read-only. Copy the suggestion instead.
제안이 원문과 같습니다.=The suggestion matches the source.
텍스트 문서는 8 MB까지 편집할 수 있습니다.=Text documents have an 8 MB editing limit.
수식으로 해석될 수 있는 내용은 셀에 적용할 수 없습니다.=Folio cannot insert text that a cell could interpret as a formula.
이미 요청한 내용입니다.=A request is already in progress.
연결 설정을 마쳐 주세요.=Finish setting up your connection.
사용할 AI 연결을 설정하세요.=Set up an AI connection first.
이 도구에서는 제안을 복사해 사용하세요.=Copy the suggestion to use it in this tool.
그림 데이터는 삽입할 수 없습니다.=Image data cannot be inserted.
사진의 문자 레이어는 4 KB까지 지원합니다.=Photo text layers support up to 4 KB.
결과를 받지 않습니다. 이미 전송된 요청은 서버에서 처리될 수 있습니다.=Folio will ignore the result. The server may still process a request that was already sent.
제안을 복사했습니다.=Suggestion copied.
편집 모드로 전환하세요.=Switch to edit mode first.
편집을 마친 뒤 삽입 위치를 선택하세요.=Finish editing, then choose where to insert the text.
저장이나 열기가 끝난 뒤 다시 시도하세요.=Try again after the file finishes saving or opening.
삽입을 요청했습니다. 문서에서 결과를 확인하세요.=Insertion requested. Check the document for the result.
모델 ID를 영문·숫자로 시작하는 120자 이내로 입력하세요.=Enter a model ID of up to 120 characters starting with a letter or digit.
로컬 서버와 포트를 확인하세요.=Check the local server and port.
모델 목록 형식이 올바르지 않습니다.=The server returned an invalid model list.
모델이 없습니다. 모델 ID를 직접 입력하세요.=No models found. Enter a model ID manually.
로컬 포트는 1024~65535 사이로 입력하세요.=Enter a local port from 1024 to 65535.
공백 없는 API 키를 입력하세요.=Enter an API key without spaces.
모델 ID에 API 키를 넣을 수 없습니다.=Do not include the API key in the model ID.
이 연결에는 API 키를 사용할 수 없습니다.=This connection does not accept an API key.
AI 연결을 다시 설정하세요.=Set up your AI connection again.
API 키를 확인하세요.=Check your API key.
작성 요청을 취소했습니다.=Writing request canceled.
AI 서버에 연결하지 못했습니다. 서버 실행 상태와 주소를 확인하세요.=Could not reach the AI server. Check its address and make sure it is running.
AI 응답 형식이나 내용이 올바르지 않습니다.=The AI response has invalid content or formatting.
작성 요청은 공백이 아닌 내용을 포함해 12,000바이트 이내로 입력해 주세요.=Enter a nonblank request of up to 12,000 bytes.
원문은 200,000바이트 이내로 선택해 주세요.=Select up to 200,000 bytes of source text.
보이지 않는 제어 문자를 지운 뒤 다시 시도하세요.=Remove hidden control characters and try again.
공식 Codex CLI를 찾을 수 없습니다.=Could not find the official Codex CLI.
Codex 응답 시간이 초과되었습니다.=Codex timed out.
Codex CLI를 실행하지 못했습니다.=Could not start the Codex CLI.
Codex 입력을 열지 못했습니다.=Could not open the Codex input stream.
작성 요청을 전송하지 못했습니다.=Could not send the writing request.
Codex 실행 상태를 확인하지 못했습니다.=Could not check the Codex process status.
작성에 실패했습니다. 공식 Codex CLI 로그인 상태와 버전을 확인해 주세요.=Writing failed. Check your Codex CLI version and sign-in status.
Codex 임시 작업 폴더를 준비하지 못했습니다.=Could not create a temporary folder for Codex.
임시 폴더에 절대 경로가 필요합니다.=The temporary folder needs an absolute path.
"#;
