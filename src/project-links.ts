import {startupSession} from './startup-session';
import {label} from './ui-language';

/** The Studio tabs own the document state. These links only switch to them.
 * A project may have several tabs, so the tool ID alone isn't a destination. */
export function installProjectLinks(strip:HTMLElement, summary:HTMLButtonElement, open:()=>Promise<void>){
  let count=0;
  // The slot stays in the toolbar when the links move. Its measured width
  // therefore never depends on the contents of the strip itself.
  const slot=strip.parentElement!;
  const titlebar=summary.closest<HTMLElement>('.titlebar');
  const layout=()=>{
    const hasTabs=count>0 && strip.childElementCount>0;
    const needed=Math.min(3,count)*98;
    const useTitle=!!titlebar && hasTabs && window.innerWidth>=760 &&
      (slot.clientWidth<needed || !slot.clientHeight);
    const visible=hasTabs && (useTitle || (slot.clientWidth>=98 && slot.clientHeight>0));
    if(useTitle && strip.parentElement!==titlebar)summary.before(strip);
    if(!useTitle && strip.parentElement!==slot)slot.append(strip);
    strip.hidden=!visible;
    summary.hidden=!count||visible;
  };
  // Embedders without a size observer can still switch projects. The same
  // layout function runs when tabs change and on a window resize.
  const resize=typeof ResizeObserver==='function'?new ResizeObserver(layout):undefined;
  resize?.observe(slot);
  // Some editors hide the toolbar altogether. Its size then stays zero
  // across window resizes even as title space becomes available.
  window.addEventListener('resize',layout);
  function sync(total:number){
    count=total;
    const buttons=total?Array.from(document.querySelectorAll<HTMLButtonElement>(
      '#studio[hidden] .studio-tabs > .studio-tab'
    )):[];
    slot.hidden=!buttons.length;
    strip.setAttribute('aria-label',label('열린 작업'));
    const links=buttons.map(tab=>{
      const link=document.createElement('button');
      link.type='button';
      link.className='project-link';
      link.title=tab.title;
      link.dataset.tool=tab.dataset.tool||'';
      if(tab.getAttribute('aria-selected')==='true')link.dataset.last='true';
      const icon=tab.querySelector('.studio-tab-icon svg');
      if(icon)link.append(icon.cloneNode(true));
      const name=document.createElement('span');
      name.textContent=tab.querySelector('.studio-tab-name')?.textContent||tab.title;
      link.append(name);
      link.onclick=async()=>{
        if(!tab.isConnected||!tab.closest('#studio[hidden]'))return;
        await open();
        // Use the same selection path as a visible tab. Never forward the
        // original pointer target or its close affordance.
        if(tab.isConnected&&tab.closest('#studio[open]')&&tab.getAttribute('aria-selected')!=='true')tab.click();
      };
      return link;
    });
    strip.replaceChildren(...links);
    layout();
    const last=strip.querySelector<HTMLElement>('[data-last]');
    if(last)strip.scrollLeft=Math.max(0,last.offsetLeft+last.offsetWidth-strip.clientWidth);
  }
  startupSession.syncProjectLinks=sync;
  sync(startupSession.resumeCount??0);
  return ()=>{
    resize?.disconnect();
    window.removeEventListener('resize',layout);
    if(strip.parentElement!==slot)slot.append(strip);
    slot.hidden=true;
    if(startupSession.syncProjectLinks===sync)delete startupSession.syncProjectLinks;
    strip.replaceChildren();
  };
}
