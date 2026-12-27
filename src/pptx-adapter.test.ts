import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PptxEditor } from './pptx-editor';
import { getSlideNotes, getSlides, getSlideShapes, getSlideSize, getShapeBoundsResolved, getShapeText, loadPresentation, createPresentation, addTitleSlide, savePresentation } from '@office-kit/pptx';
import { activePptxAdapterSource } from './pptx-adapter-fixture';

let host: HTMLElement, editor: PptxEditor;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '12px Arial', measureText: (text: string) => ({ width: text.length * 6, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }),
  } as unknown as CanvasRenderingContext2D);
  host = document.createElement('div'); host.style.cssText = 'width:1000px;height:700px'; document.body.append(host);
  editor = new PptxEditor(host);
});
afterEach(() => { editor?.destroy(); host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Pinned PPTX adapter with the actual editing engine', () => {
  it.for([
    {title:'사업 보고',query:'사업',value:'실적',matches:1,expected:'실적 보고'},
    {title:'앞😀닭값 닭값 뒤',query:'닭값',value:'닭값 할인',matches:2,expected:'앞😀닭값 할인 닭값 할인 뒤'},
    {title:'각 각 가',query:'가',value:'확인',matches:1,expected:'각 각 확인'},
  ])('keeps Korean search drafts out of slide history and replaces the full range in $title',{timeout:15000},async({title,query,value,matches,expected},{onTestFinished})=>{
    // jsdom does not implement modal dialogs. Keep the actual engine UI and
    // dispatch real input events through the shadow boundary.
    const prototype=HTMLDialogElement.prototype;
    if(!prototype.showModal){
      Object.defineProperty(prototype,'showModal',{configurable:true,value(this:HTMLDialogElement){this.open=true;}});
      onTestFinished(()=>{Reflect.deleteProperty(prototype,'showModal');});
    }
    const deck=createPresentation();addTitleSlide(deck,title);
    await editor.load(await savePresentation(deck),'보고.pptx');
    const shadow=host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    const before=editor.context();
    await editor.command('search');
    await vi.waitFor(()=>expect(shadow.querySelector('[data-officer-find]')).not.toBeNull());
    const dialog=shadow.querySelector<HTMLDialogElement>('[data-officer-find]')!;
    expect(dialog.getAttribute('aria-label')).toBe('찾기 및 바꾸기');
    const fields=dialog.querySelectorAll('input');
    for(const [i,term] of [query,value].entries()){
      fields[i].value=term;fields[i].dispatchEvent(new Event('input',{bubbles:true,composed:true}));
    }
    await vi.waitFor(()=>expect(dialog.textContent).toContain(`검색 결과 1 / ${matches}`));
    expect(editor.context()).toMatchObject({dirty:false,revision:before.revision});
    Array.from(dialog.querySelectorAll('button')).find(el=>el.textContent?.trim()==='모두 바꾸기')!.click();
    await vi.waitFor(()=>expect(editor.context().dirty).toBe(true));
    expect(editor.context().revision).toBeGreaterThan(before.revision);
    dialog.querySelector('button')!.click();
    await vi.waitFor(()=>expect(dialog.isConnected).toBe(false));
    const saved=await loadPresentation((await editor.export()).bytes);
    expect(getShapeText(getSlideShapes(getSlides(saved)[0])[0])).toBe(expected);
  });
  it('keeps title prompts on the editing surface and out of saved and printed slides', async () => {
    await editor.newDocument();
    const shadow=host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    await vi.waitFor(()=>expect(shadow.querySelector('[data-officer-prompt]')?.getAttribute('data-officer-prompt')).toBe('두 번 눌러 제목 입력'));
    const {bytes}=await editor.export();
    const deck=await loadPresentation(bytes),slide=getSlides(deck)[0];
    expect(getSlideShapes(slide).map(s=>getShapeText(s))).toEqual(['','']);
    for(const shape of getSlideShapes(slide)){
      const box=getShapeBoundsResolved(deck,shape)!;
      expect(box.x*2+box.w).toBe(getSlideSize(deck)!.width);
    }
    const {safePrintPptx}=await import('./pptx-codec');
    const print=await safePrintPptx(bytes);
    expect(print.html).not.toContain('Untitled presentation');
    expect(print.html).not.toContain('두 번 눌러');
    const existing=createPresentation();
    addTitleSlide(existing,'Untitled presentation');
    const original=await savePresentation(existing);
    await editor.load(original,'영문.pptx');
    expect((await safePrintPptx((await editor.export()).bytes)).html).toContain('Untitled presentation');
  });

  it('leaves English document text and an untouched PPTX byte stream unchanged under Korean UI', async () => {
    const presentation = createPresentation(); addTitleSlide(presentation, 'Home');
    const source = await savePresentation(presentation); await editor.load(source, 'English content.pptx');
    const shadow = host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    expect(shadow.querySelector('#ribbon-tab-home')!.textContent).toBe('홈');
    expect(shadow.querySelector('#ribbon-tab-draw')!.textContent).toBe('그리기');
    expect([...shadow.querySelectorAll('svg text')].some(element => element.textContent === 'Home')).toBe(true);
    expect((await editor.export()).bytes).toEqual(source); expect(editor.context().dirty).toBe(false);
  }, 15000);

  it('keeps a clicked shape in place after a missed release, but commits a held primary drag', async () => {
    const presentation = createPresentation(); addTitleSlide(presentation, '포인터 검증');
    const source = await savePresentation(presentation);
    await editor.load(source, 'pointer.pptx');
    const shadow = host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    const hit = () => shadow.querySelector<HTMLElement>('.hit')!;
    function pointer(target: EventTarget, type: string, buttons: number, x: number, pointerId = 1) {
      const event = new MouseEvent(type, { button: 0, buttons, clientX: x, clientY: 100, bubbles: true, composed: true });
      Object.defineProperty(event, 'pointerId', {value: pointerId});
      target.dispatchEvent(event);
    }
    pointer(hit(), 'pointerdown', 1, 100);
    pointer(hit(), 'pointermove', 0, 160);
    pointer(hit(), 'pointerup', 0, 160);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(editor.context().dirty).toBe(false);
    expect((await editor.export()).bytes).toEqual(source);
    pointer(hit(), 'pointerdown', 1, 100);
    pointer(hit(), 'pointerup', 0, 120, 2);
    pointer(hit(), 'pointermove', 1, 160);
    pointer(window, 'pointerup', 0, 160);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(editor.context().dirty).toBe(true);
    expect((await editor.export()).bytes).not.toEqual(source);
  }, 15000);

  it.each(['hover','chord','menu','bad-release','esc','blur','return','release-at-origin','outside-hover','outside-cancel'])('discards the live position after %s, preserving the saved slide and history',async ending=>{
    const deck=createPresentation();addTitleSlide(deck,'도형 이동 취소');
    const source=await savePresentation(deck);
    await editor.load(source,'취소.pptx');
    const shadow=host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    const pointer=(type:string,x:number,buttons:number)=>{
      const event=new MouseEvent(type,{button:0,buttons,clientX:x,clientY:100,bubbles:true,composed:true});
      Object.defineProperty(event,'pointerId',{value:1});
      shadow.querySelector('.hit')!.dispatchEvent(event);
    };
    pointer('pointerdown',100,1);pointer('pointermove',150,1);
    await new Promise(resolve=>setTimeout(resolve,55));
    if(ending==='hover')pointer('pointermove',260,0);
    if(ending==='chord')pointer('pointermove',200,3);
    if(ending==='menu')pointer('contextmenu',200,2);
    if(ending==='esc')window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
    if(ending==='blur')window.dispatchEvent(new Event('blur'));
    if(ending==='return')pointer('pointermove',101,1);
    if(ending.startsWith('outside-')){
      const outside=new MouseEvent(ending==='outside-hover'?'pointermove':'pointercancel',{buttons:0,clientX:320,clientY:240,bubbles:true});
      document.body.dispatchEvent(Object.assign(outside,{pointerId:1}));
    }
    pointer('pointerup',ending==='return'||ending==='release-at-origin'?101:180,ending==='bad-release'?2:0);
    await new Promise(resolve=>setTimeout(resolve,100));
    expect(editor.context().dirty).toBe(false);
    expect((await editor.export()).bytes).toEqual(source);
  },15000);

  it('keeps the compact slide menu, language picker and command search independently operable', async () => {
    editor.destroy();
    host.style.width='780px';
    const chrome={file:vi.fn(),close:vi.fn(),command:vi.fn()};
    editor=new PptxEditor(host,{chrome,locale:'en'});
    await editor.newDocument();
    const shadow=host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    const strip=shadow.querySelector<HTMLElement>('.topbar.compact')!;
    const language=strip.querySelector<HTMLSelectElement>('.right .lang select')!;
    const search=strip.querySelector<HTMLButtonElement>('.right .palette-btn')!;
    const comments=strip.querySelector<HTMLButtonElement>('.folio-commands .folio-comments')!;
    const picker=strip.querySelector<HTMLSelectElement>('.folio-tools')!;
    expect(language.selectedOptions[0].text).toBe('English');
    expect(search.getAttribute('aria-label')).toMatch(/Search/);
    expect(search.querySelector('svg')).not.toBeNull();
    expect(comments.title).toMatch(/Comments/);
    expect(picker.selectedOptions[0].text).toBe('Home');
    const file=strip.querySelector<HTMLButtonElement>('.menubar .folio-file')!;
    file.click();expect(chrome.file).toHaveBeenCalledWith(file,true);
    const more=strip.querySelector<HTMLButtonElement>('.quick .more-anchor .qat')!;
    more.click();await Promise.resolve();
    expect(strip.querySelector('.more-menu')?.textContent).toContain('Open');
    more.click();await Promise.resolve();
    search.click();await Promise.resolve();
    const input=shadow.querySelector<HTMLInputElement>('.palette input.search')!;
    expect(input).not.toBeNull();
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await Promise.resolve();
    expect(shadow.querySelector('.palette')).toBeNull();
    language.value='ko';language.dispatchEvent(new Event('change',{bubbles:true}));
    await vi.waitFor(()=>expect(picker.selectedOptions[0].text).toBe('홈'));
    expect(comments.getAttribute('aria-label')).toBe(comments.title);
    expect(comments.title).toMatch(/[가-힣]/);
    expect(editor.context().dirty).toBe(false);
  },15000);

  it('switches Korean, English and Japanese UI without changing menu command identity', async () => {
    await editor.newDocument(); await new Promise(resolve => setTimeout(resolve, 20));
    const shadow = host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    const language = shadow.querySelector<HTMLSelectElement>('select[aria-label="언어"]')!;
    expect([...language.options].map(option => option.value)).toContain('ko');
    expect(language.selectedOptions[0].textContent).toBe('한국어');
    expect(shadow.querySelector('#ribbon-tab-home')!.textContent).toBe('홈');
    expect(shadow.querySelector('.menubar')!.textContent).toContain('파일');
    language.value = 'en'; language.dispatchEvent(new Event('change', { bubbles: true })); await Promise.resolve();
    expect(shadow.querySelector('#ribbon-tab-home')!.textContent).toBe('Home');
    expect(shadow.querySelector('#ribbon-tab-draw')!.textContent).toBe('Draw');
    expect(shadow.querySelector('.menubar')!.textContent).toContain('File');
    language.value = 'ja'; language.dispatchEvent(new Event('change', { bubbles: true })); await Promise.resolve();
    expect(shadow.querySelector('#ribbon-tab-home')!.textContent).toBe('ホーム');
    language.value = 'ko'; language.dispatchEvent(new Event('change', { bubbles: true })); await Promise.resolve();
    expect(shadow.querySelector('#ribbon-tab-home')!.textContent).toBe('홈');
    expect(shadow.querySelector('#ribbon-tab-draw')!.textContent).toBe('그리기');
    expect(editor.context().dirty).toBe(false);
  }, 15000);

  it('labels common drawing and font controls while preserving font names and the original document', async () => {
    const presentation = createPresentation(); addTitleSlide(presentation, 'Draw');
    const source = await savePresentation(presentation); await editor.load(source, 'font-controls.pptx');
    const shadow = host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    shadow.querySelector('.hit')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
    await new Promise(resolve => setTimeout(resolve, 10));
    // The engine collapses groups in the zero-layout DOM used by these tests.
    const fontGroup = shadow.querySelector<HTMLButtonElement>('.home section[aria-label="글꼴"] .group-trigger');
    fontGroup?.click(); await Promise.resolve();
    const font = shadow.querySelector<HTMLInputElement>('.font-field input')!;
    expect(font.getAttribute('aria-label')).toBe('글꼴'); expect(font.placeholder).toBe('혼합 또는 상속');
    const choices = shadow.querySelector<HTMLButtonElement>('.font-field [aria-label="글꼴 선택"]')!;
    expect(choices.disabled).toBe(false); choices.click(); await Promise.resolve();
    expect(shadow.querySelector('.font-menu [aria-label="글꼴 검색"]')).not.toBeNull();
    expect([...shadow.querySelectorAll('.font-menu button')].some(button => button.textContent === 'Arial')).toBe(true);
    expect(shadow.querySelector('[aria-label="글자 크기 선택"]')).not.toBeNull();
    choices.click(); await Promise.resolve();
    shadow.querySelector<HTMLButtonElement>('button[aria-label="문자 간격"]')!.click(); await Promise.resolve();
    const spacing = shadow.querySelector<HTMLElement>('[role="menu"][aria-label="문자 간격"]')!;
    expect(spacing.textContent).toContain('보통'); expect(spacing.textContent).not.toContain('기본 보기');
    spacing.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await Promise.resolve();
    fontGroup?.click(); await Promise.resolve();
    shadow.querySelector<HTMLButtonElement>('#ribbon-tab-insert')!.click(); await Promise.resolve();
    const shapes = shadow.querySelector<HTMLButtonElement>('button[aria-label="도형"]')!;
    shapes.click(); await Promise.resolve();
    expect(shadow.querySelector('.shape-gallery [aria-label="사각형"]')).not.toBeNull();
    for (const name of ['이등변삼각형', '오각별', '꺾인 화살표', '왼쪽 중괄호', '같지 않음']) {
      expect(shadow.querySelector(`.shape-gallery [aria-label="${name}"]`)?.getAttribute('title')).toBe(name);
    }
    // A pointerdown on the translated trigger must not close the gallery before
    // its own click can toggle it; upstream matched the English label only.
    shapes.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true })); await Promise.resolve();
    expect(shadow.querySelector('.shape-gallery')).not.toBeNull();
    shapes.click(); await Promise.resolve();
    expect(shadow.querySelector('.shape-gallery')).toBeNull();
    shadow.querySelector<HTMLButtonElement>('#ribbon-tab-draw')!.click(); await Promise.resolve();
    expect(shadow.querySelector('[aria-label="그리기"]')).not.toBeNull();
    expect(shadow.querySelector('[aria-label="펜: 검정, 1 mm"]')).not.toBeNull();
    expect(shadow.querySelector('[aria-label="올가미 선택"]')).not.toBeNull();
    expect(shadow.querySelector('[aria-label="지우개 옵션"]')).not.toBeNull();
    expect(editor.context().dirty).toBe(false);
    expect((await editor.export()).bytes).toEqual(source);
  }, 15000);

  it('replaces cloud sharing with the guarded host copy action and keeps real comments', async () => {
    editor.destroy(); const shortcut = vi.fn(); editor = new PptxEditor(host, { onShortcut: shortcut, locale: 'ko' });
    await editor.newDocument(); await new Promise(resolve => setTimeout(resolve, 20));
    const shadow = host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    const copy = shadow.querySelector<HTMLButtonElement>('.share')!;
    expect(copy.getAttribute('aria-label')).toBe('사본 저장'); expect(copy.hasAttribute('aria-haspopup')).toBe(false);
    copy.click(); expect(shortcut).toHaveBeenCalledExactlyOnceWith('save-as'); expect(shadow.querySelector('.share-menu')).toBeNull();
    const notes = shadow.querySelector<HTMLElement>('[aria-label="발표자 노트 내용"]')!;
    notes.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true }));
    copy.click(); expect(shortcut).toHaveBeenCalledTimes(1);
    notes.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true }));
    shadow.querySelector<HTMLButtonElement>('.comments')!.click(); await Promise.resolve();
    expect(shadow.querySelector('[role="dialog"][aria-label="댓글"]')).not.toBeNull();
  }, 15000);

  it('preserves invalid input and rejects saving before mutating the document', async () => {
    await editor.newDocument(); await new Promise(resolve => setTimeout(resolve, 20));
    const shadow = host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    const notes = shadow.querySelector<HTMLElement>('[aria-label="발표자 노트 내용"]')!;
    const before = new InputEvent('beforeinput', { bubbles: true, composed: true, cancelable: true, data: '\u0000' });
    notes.dispatchEvent(before); expect(before.defaultPrevented).toBe(true);
    // Defensive validation also catches programmatic input bypassing beforeinput.
    notes.textContent = '보관할 글\u0000';
    notes.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
    await expect(editor.export()).rejects.toThrow('입력 확정에 실패');
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="보관된 입력"]')!.value).toBe('보관할 글\u0000'); expect(editor.context().dirty).toBe(true);
    expect(await editor.export({ recovery: true })).toBeNull();
  }, 15000);

  it('does not clear the actual notes draft when its transaction fails', async () => {
    // Execute the generated commit body with a failing mutation. Native ESM
    // dependency imports cannot be intercepted by vi.mock in the bundled editor.
    const source = activePptxAdapterSource();
    const start = source.indexOf('function commit() {', source.indexOf('function NotesPane('));
    const end = source.indexOf('\n\tfunction formatInRanges', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const commitSource = source.slice(start, end);
    const presentation = {}, slide = {}, pendingParagraphs = new Set([1]);
    const env: Record<string, any> = {
      composing: false, pending: true, changes: [{ start: 0, end: 0, text: '잃으면 안 되는 메모' }],
      value: '잃으면 안 되는 메모', get: (x: unknown) => x, timer: undefined, pendingParagraphs, presentation, slide,
      getSlides: () => [slide], setSlideNotes: () => { throw new Error('Injected transaction failure'); },
      doc: { pres: presentation, transact: (_label: string, mutation: () => void) => mutation() },
      editor: { officerFailedDrafts: [], officerValidText: () => true, toast: vi.fn() }, t: (x: string) => x,
    };
    new Function('env', `with (env) { ${commitSource}; commit(); }`)(env);
    expect(env.pending).toBe(true); expect(env.changes[0].text).toBe('잃으면 안 되는 메모'); expect(pendingParagraphs.has(1)).toBe(true);
    expect(env.editor.toast).toHaveBeenCalledWith('error', expect.stringContaining('Injected'));
  });

  it('keeps a Korean slide-text composition open during recovery and commits it once for manual save', async () => {
    await editor.newDocument(); await new Promise(resolve => setTimeout(resolve, 20));
    const shadow = host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    expect(shadow.querySelector('foreignObject')).toBeNull();
    shadow.querySelector('.hit')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
    await new Promise(resolve => setTimeout(resolve, 10));
    const text = shadow.querySelector<HTMLElement>('[aria-label="텍스트 편집"]')!;
    expect(text).not.toBeNull();
    text.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true }));
    text.textContent = '한글 슬라이드';
    text.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertCompositionText', isComposing: true, data: '한글 슬라이드' }));
    expect(await editor.export({ recovery: true })).toBeNull();
    await expect(editor.export()).rejects.toThrow('입력');
    expect(shadow.querySelector('[aria-label="텍스트 편집"]')).toBe(text);
    text.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: '한글 슬라이드' }));
    expect(await editor.export({ recovery: true })).toBeNull();
    const saved = await editor.export(), presentation = await loadPresentation(saved.bytes);
    expect(getShapeText(getSlideShapes(getSlides(presentation)[0])[0])).toBe('한글 슬라이드');
    expect(shadow.querySelector('foreignObject')).toBeNull();
    expect([...shadow.querySelectorAll('svg text')].some(text => text.textContent?.includes('한글'))).toBe(true);
    expect(editor.notifySaved(saved.revision)).toBe(true);
    expect(shadow.querySelector('[aria-label="텍스트 편집"]')).toBeNull();
  }, 15000);

  it('commits live notes directly, exports Korean text, and preserves undo', async () => {
    await editor.newDocument(); await new Promise(resolve => setTimeout(resolve, 20));
    const shadow = host.querySelector('office-kit-pptx-editor')!.shadowRoot!;
    const notes = shadow.querySelector<HTMLElement>('[aria-label="발표자 노트 내용"]')!;
    expect(notes).not.toBeNull();
    notes.textContent = '한글 발표 메모';
    notes.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: '한글 발표 메모' }));
    await Promise.resolve();
    expect(editor.context().dirty).toBe(true);
    expect(await editor.export({ recovery: true })).toBeNull();
    const saved = await editor.export();
    const presentation = await loadPresentation(saved.bytes);
    expect(getSlideNotes(getSlides(presentation)[0])).toBe('한글 발표 메모');
    expect(editor.notifySaved(saved.revision)).toBe(true);
    await editor.command('undo');
    const undone = await loadPresentation((await editor.export()).bytes);
    expect(getSlideNotes(getSlides(undone)[0]) ?? '').toBe('');
    expect(editor.context().dirty).toBe(true);
    await editor.command('redo');
    expect(editor.context().dirty).toBe(false);
    const restored=await loadPresentation((await editor.export()).bytes);
    expect(getSlideNotes(getSlides(restored)[0])).toBe(getSlideNotes(getSlides(await loadPresentation(saved.bytes))[0]));
  }, 15000);
});
