import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {installProjectLinks} from './project-links';
import {showStudioResume,startupSession} from './startup-session';

let resize:()=>void;
let release:()=>void;
let width=430;
const get=(selector:string)=>document.querySelector<HTMLButtonElement>(selector)!;
beforeEach(()=>{
  width=430;
  vi.stubGlobal('ResizeObserver',class{
    constructor(callback:()=>void){resize=callback;}
    observe(){}
    disconnect(){}
  });
  document.body.innerHTML=`
    <header class="titlebar"><button class="resume-studio"></button></header>
    <div id="project-space"><div id="project-links"></div></div>
    <dialog id="studio" hidden><div class="studio-tabs">
      <button class="studio-tab" data-tool="cad" aria-selected="false">
        <span class="studio-tab-name">A &lt;1&gt; *</span><span class="studio-tab-x">×</span>
      </button>
      <button class="studio-tab" data-tool="cad" aria-selected="true">
        <span class="studio-tab-name">B</span>
      </button>
    </div></dialog>`;
  Object.defineProperties(get('#project-space'),{
    clientHeight:{value:22},clientWidth:{get:()=>width}
  });
});
afterEach(()=>{
  release();delete startupSession.resumeCount;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('chooses a particular tab even with two drawings from the same tool',async()=>{
  const root=get('#studio'),first=get('.studio-tab');
  const select=vi.fn();
  first.onclick=select;
  const open=vi.fn(async()=>{
    root.hidden=false;root.setAttribute('open','');showStudioResume(0);
  });
  release=installProjectLinks(get('#project-links'),get('.resume-studio'),open);
  showStudioResume(2);
  const link=get('.project-link');
  expect(link.textContent).toBe('A <1> *');
  expect(link.querySelector('.studio-tab-x')).toBeNull();
  expect(get('[data-last]').textContent).toBe('B');
  link.click();
  await vi.waitFor(()=>expect(select).toHaveBeenCalledOnce());
  expect(open).toHaveBeenCalledOnce();
  expect(get('#project-links').childElementCount).toBe(0);
  expect(get('.resume-studio').hidden).toBe(true);
});

it('moves the same links when a document has no spare toolbar space',()=>{
  vi.stubGlobal('innerWidth',1200);
  release=installProjectLinks(get('#project-links'),get('.resume-studio'),vi.fn());
  showStudioResume(2);
  const first=get('.project-link');
  width=145;resize();
  expect(get('.titlebar .project-link')).toBe(first);
  expect(get('.resume-studio').hidden).toBe(true);
  width=0;resize();
  expect(get('.titlebar .project-link')).toBe(first);
  vi.stubGlobal('innerWidth',620);
  window.dispatchEvent(new Event('resize'));
  expect(get('.resume-studio').hidden).toBe(false);
  expect(get('#project-links').hidden).toBe(true);
  width=450;resize();
  expect(get('#project-space .project-link')).toBe(first);
  expect(get('#project-links').hidden).toBe(false);
  showStudioResume(0);
  expect(get('#project-space').hidden).toBe(true);
});

it('keeps the last-project shortcut available with a compact or hidden toolbar',()=>{
  vi.stubGlobal('innerWidth',620);
  release=installProjectLinks(get('#project-links'),get('.resume-studio'),vi.fn());
  showStudioResume(2);
  expect(get('.resume-studio').hidden).toBe(true);
  width=66;resize();
  expect(get('.resume-studio').hidden).toBe(false);
  expect(get('#project-links').hidden).toBe(true);
  width=340;resize();
  expect(get('.resume-studio').hidden).toBe(true);
  showStudioResume(0);width=0;resize();
  expect(get('.resume-studio').hidden).toBe(true);
});

it('still opens documents and reacts to window resizes without ResizeObserver',()=>{
  vi.stubGlobal('ResizeObserver',undefined);
  vi.stubGlobal('innerWidth',1024);
  release=installProjectLinks(get('#project-links'),get('.resume-studio'),vi.fn());
  showStudioResume(2);
  expect(get('#project-space .project-link').textContent).toBe('A <1> *');
  width=0;
  window.dispatchEvent(new Event('resize'));
  expect(get('.titlebar .project-link').textContent).toBe('A <1> *');
  expect(get('.resume-studio').hidden).toBe(true);
});

it('leaves the active document alone when opening is blocked or the tab is gone',async()=>{
  const first=get('.studio-tab'),select=vi.fn(),open=vi.fn(async()=>{});
  first.onclick=select;
  release=installProjectLinks(get('#project-links'),get('.resume-studio'),open);
  showStudioResume(2);
  get('.project-link').click();await Promise.resolve();
  first.remove();
  get('.project-link').click();await Promise.resolve();
  expect(open).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
});
