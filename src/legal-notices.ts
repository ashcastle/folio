import {label,language,localizeControls} from './ui-language';
import './legal-notices.css';

const hostSelector='.menubar-right, .startup-menu';
let installed:{button:HTMLButtonElement;dialog:HTMLDialogElement}|undefined;

/** Keep legal notices accessible in both the launcher and document editor. */
export function installLegalNotices(): void {
  const host = document.querySelector(hostSelector);
  if (!host) return;
  if (installed?.dialog.isConnected) {
    if (installed.button.parentElement !== host) host.append(installed.button);
    return;
  }
  document.querySelector('#officer-legal-dialog')?.remove();
  document.querySelector('#officer-legal-button')?.remove();
  const button = document.createElement('button');
  button.id = 'officer-legal-button';
  button.type = 'button';
  button.textContent = 'Folio 정보';
  button.setAttribute('aria-label','Folio 정보 및 라이선스');
  localizeControls(button);
  const dialog = document.createElement('dialog');
  dialog.id = 'officer-legal-dialog';
  dialog.setAttribute('aria-labelledby', 'officer-legal-title');
  dialog.innerHTML = `<h2 id="officer-legal-title">Folio</h2>
    <p>Folio 기여자의 저작권은 유지됩니다. 자체 코드는 GNU AGPL v3 전용(AGPL-3.0-only)으로 제공됩니다. 제3자 코드·글꼴은 각각의 라이선스를 따릅니다.</p>
    <p>법률이 허용하는 범위에서 어떠한 보증도 제공하지 않습니다. 복제·수정·배포 조건과 책임 제한은 라이선스 원문을 확인하세요.</p>
    <p>배포자는 이 버전에 대응하는 소스와 빌드 자료를 함께 제공해야 합니다. 수정 버전을 네트워크 서비스로 제공하는 경우 원격 사용자의 대응 소스 접근 요건도 확인하세요.</p>
    <p>본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.</p>
    <p>Folio는 독립 오픈소스 프로젝트입니다. Microsoft·한글과컴퓨터·Apple 및 동명의 다른 소프트웨어와 제휴하지 않습니다.</p>
    <p>일반 편집은 로컬에서 처리합니다. AI 실행 시 선택한 제공자에게 요청·문서 문맥·첨부·대화 및 기억이 전송될 수 있습니다.</p>
    <div class="officer-legal-actions"><button type="button" data-legal="license">AGPL 원문</button><button type="button" data-legal="third-party">제3자 라이선스 목록</button><button type="button" data-legal="studio">창작 도구 라이선스</button><button type="button" data-legal="sources">MPL 소스 안내</button></div>
    <pre id="officer-legal-text" hidden tabindex="0" aria-label="라이선스 내용"></pre>
    <iframe id="officer-mpl-source" title="MPL 구성요소 원본 소스" hidden style="width:100%;height:45vh;border:1px solid #aaa"></iframe>
    <form method="dialog"><button type="submit">닫기</button></form>`;
  const output = dialog.querySelector<HTMLPreElement>('pre')!;
  for (const control of dialog.querySelectorAll<HTMLButtonElement>('[data-legal]')) {
    control.onclick = async () => {
      const frame = dialog.querySelector<HTMLIFrameElement>('#officer-mpl-source')!;
      frame.hidden = control.dataset.legal !== 'sources';
      if (!frame.hidden) frame.src = '/compliance/mpl/index.html';
      output.hidden = false;
      output.textContent = language()==='en'?'Loading…':'불러오는 중…';
      try {
        const path = control.dataset.legal === 'studio' ? '/studio/NOTICE.txt' : control.dataset.legal === 'license' ? '/licenses/AGPL-3.0.txt' : control.dataset.legal === 'sources' ? '/compliance/mpl/NOTICE.txt' : '/third-party/NOTICE.txt';
        const response = await fetch(path);
        if (!response.ok) throw new Error(language()==='en'?'Could not load the license. See LICENSE and THIRD_PARTY_NOTICES.md in the source package.':'라이선스 파일을 불러오지 못했습니다. 배포 소스의 LICENSE와 THIRD_PARTY_NOTICES.md를 확인하세요.');
        output.textContent = await response.text();
      } catch (error) { output.textContent = error instanceof Error ? error.message : String(error); }
    };
  }
  button.onclick = () => {
    localizeControls(dialog);
    // The licenses and source frame are intentionally excluded from translation.
    output.setAttribute('aria-label',label('라이선스 내용'));
    dialog.querySelector<HTMLIFrameElement>('#officer-mpl-source')!.title=label('MPL 구성요소 원본 소스');
    dialog.showModal();
  };
  host.append(button);
  document.body.append(dialog);
  installed={button,dialog};

  // Back restores the parked launcher as a direct child of body. The editor
  // stays mounted behind it, so move the one button with its live dialog.
  const observer=new MutationObserver(changes=>{
    if (!dialog.isConnected) {
      observer.disconnect();
      if (installed?.dialog===dialog) installed=undefined;
      return;
    }
    if (changes.some(change=>[...change.addedNodes,...change.removedNodes]
        .some(node=>node instanceof Element && node.id==='officer-startup'))) {
      const active=document.querySelector(hostSelector);
      if (active && button.parentElement!==active) active.append(button);
    }
  });
  observer.observe(document.body,{childList:true});
}
