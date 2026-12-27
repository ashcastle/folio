import {afterEach,expect,it,vi} from 'vitest';
import {installLegalNotices} from './legal-notices';
import {bindControls,setLanguage} from './ui-language';
afterEach(()=>{document.body.replaceChildren();setLanguage('ko',false);vi.unstubAllGlobals();});

it('restores the About button and its accessible name after an English first launch',()=>{
  document.body.innerHTML='<section id="officer-startup"><div class="startup-menu"></div></section>';
  setLanguage('en',false);
  installLegalNotices();
  const release=bindControls(document.querySelector('#officer-startup'));
  try{
    const button=document.querySelector<HTMLButtonElement>('#officer-legal-button')!;
    expect(button.textContent).toBe('About Folio');
    setLanguage('ko',false);
    expect(button.textContent).toBe('Folio 정보');
    expect(button.getAttribute('aria-label')).toBe('Folio 정보 및 라이선스');
    setLanguage('en',false);
    expect(button.getAttribute('aria-label')).toBe('About Folio and licenses');
  }finally{release();}
});

it('opens the connected dialog after Android Back and repeated launcher/editor switches',async()=>{
  document.body.innerHTML='<div id="app"><section id="officer-startup"><div class="startup-menu"></div></section></div>';
  const app=document.querySelector<HTMLElement>('#app')!;
  const home=document.querySelector<HTMLElement>('#officer-startup')!;
  const modal=()=>document.querySelector<HTMLDialogElement>('#officer-legal-dialog')!;
  const opened:HTMLDialogElement[]=[];
  const watch=(dialog:HTMLDialogElement)=>{dialog.showModal=()=>{opened.push(dialog);};};
  installLegalNotices();watch(modal());
  const releaseHome=bindControls(home);
  app.innerHTML='<nav class="menubar"><div class="menubar-right"></div></nav>';
  const releaseEditor=bindControls(app.querySelector('.menubar'));
  installLegalNotices();watch(modal());
  const literal='라이선스 원문 · 복사 · 저장 ⌘S';
  modal().querySelector('pre')!.textContent=literal;
  try{
    for(const code of ['en','ko'] as const){
      app.inert=true;app.style.display='none';document.body.prepend(home);
      await Promise.resolve();
      setLanguage(code,false);
      home.querySelector<HTMLButtonElement>('#officer-legal-button')!.click();
      expect(opened.at(-1)).toBe(modal());
      expect(document.querySelectorAll('#officer-legal-button')).toHaveLength(1);
      expect(document.querySelectorAll('#officer-legal-dialog')).toHaveLength(1);
      expect(modal().querySelector('form button')!.textContent).toBe(code==='en'?'Close':'닫기');
      const notice=code==='en'?'Folio is an independent open-source project.':'Folio는 독립 오픈소스 프로젝트입니다.';
      expect([...modal().querySelectorAll('p')].some(p=>p.textContent?.startsWith(notice))).toBe(true);
      expect(modal().querySelector('iframe')!.title).toBe(code==='en'?'Source for MPL components':'MPL 구성요소 원본 소스');
      expect(modal().querySelector('pre')!.getAttribute('aria-label')).toBe(code==='en'?'License text':'라이선스 내용');
      expect(modal().querySelector('pre')!.textContent).toBe(literal);
      home.remove();app.style.removeProperty('display');app.inert=false;
      await Promise.resolve();
      app.querySelector<HTMLButtonElement>('#officer-legal-button')!.click();
      expect(opened.at(-1)).toBe(modal());
    }
    expect(opened).toHaveLength(4);
  }finally{releaseHome();releaseEditor();}
});
it('makes bundled MPL source form accessible and keeps notices as text',async()=>{
 document.body.innerHTML='<div class="menubar-right"></div>';
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,text:async()=>'<script>not executed</script> MPL sources'}));
 installLegalNotices();
 const dialog=document.querySelector<HTMLDialogElement>('#officer-legal-dialog')!;
 dialog.querySelector<HTMLButtonElement>('[data-legal="sources"]')!.click();
 await vi.waitFor(()=>expect(dialog.querySelector('pre')!.textContent).toContain('MPL sources'));
 const frame=dialog.querySelector<HTMLIFrameElement>('iframe')!;
 expect(frame.hidden).toBe(false);expect(frame.getAttribute('src')).toBe('/compliance/mpl/index.html');
 expect(dialog.querySelector('pre script')).toBeNull();
 dialog.querySelector<HTMLButtonElement>('[data-legal="license"]')!.click();
 expect(frame.hidden).toBe(true);
 installLegalNotices();expect(document.querySelectorAll('#officer-legal-dialog')).toHaveLength(1);
});
