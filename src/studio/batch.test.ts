import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {language,setLanguage} from '../ui-language';
import {batchWarning,openBatch,resultPath,sizesFor} from './batch';
import type {BatchImage,StudioBridge} from './bridge';
import * as archive from './archive';
import * as files from './files';

const initialLanguage=language(),scroll=Element.prototype.scrollIntoView;
const showModal=HTMLDialogElement.prototype.showModal;
const key='officer.studio.actions.photo';
let controller:AbortController;
const get=<T extends HTMLElement=HTMLElement>(id:string)=>document.querySelector<T>('#batch-'+id)!;
const sizes=()=>get<HTMLInputElement>('sizes');
const submit=()=>get('body').dispatchEvent(new Event('submit',{cancelable:true}));
const photo=(name:string)=>new File(['image'],name,{type:'image/png'});
function open(input:File[]=[]){
  const batch=vi.fn<StudioBridge['batch']>(),stopBatch=vi.fn(),report=vi.fn();
  const api={batch,stopBatch} as unknown as StudioBridge;
  openBatch({api,root:document.body,focus:vi.fn(),busy:vi.fn(),report,signal:controller.signal},input);
  return {batch,report,stopBatch};
}
beforeEach(()=>{
  controller=new AbortController();
  const stored=new Map<string,string>();
  vi.stubGlobal('localStorage',{
    getItem:(k:string)=>stored.get(k)??null,
    setItem:(k:string,v:string)=>stored.set(k,v),
  });
  Element.prototype.scrollIntoView=vi.fn();
  HTMLDialogElement.prototype.showModal=function(this:HTMLDialogElement){this.open=true;};
  setLanguage('en',false);
});
afterEach(()=>{
  controller.abort();
  Element.prototype.scrollIntoView=scroll;
  HTMLDialogElement.prototype.showModal=showModal;
  vi.restoreAllMocks();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  setLanguage(initialLanguage,false);
});

it('accepts either original-size token without relaxing the size or count limits',()=>{
  expect(sizesFor('Original, 원본，ORIGINAL 0 8 512 16384')).toEqual([0,8,512,16384]);
  setLanguage('ko',false);
  expect(sizesFor('original, 512, 512')).toEqual([0,512]);
  for(const invalid of ['Project','Originals','-1','7','8px','16385','original,8,9,10,11',''])expect(()=>sizesFor(invalid)).toThrow();
});

it('keeps the photo project format selected as its label changes languages',()=>{
  open();
  const format=get<HTMLSelectElement>('format');
  format.value='pcraft';format.dispatchEvent(new Event('change'));
  expect(format.selectedOptions[0].text).toBe('Photo project');
  setLanguage('ko',false);
  expect(format.selectedOptions[0].text).toBe('사진 편집 원본');
  expect(format.value).toBe('pcraft');
  expect(get('private').hidden).toBe(true);
});

it('translates the open dialog, suggestions, accessibility labels and format-specific hints',()=>{
  open();
  const modal=document.querySelector('dialog')!;
  expect(modal.getAttribute('aria-label')).toBe('Batch photos');
  expect(get('close').getAttribute('aria-label')).toBe('Close batch processing');
  expect(get('list').getAttribute('aria-label')).toBe('Photos to process');
  expect(modal.textContent).not.toMatch(/[가-힣]/);
  expect(sizes().value).toBe('Original');
  expect(sizes().placeholder).toBe('Original, 1920, 640');
  expect(get('hint').textContent).toContain('transparency');
  const format=get<HTMLSelectElement>('format');
  format.value='psd';format.dispatchEvent(new Event('change'));
  expect(get('hint').textContent).toContain('document information');
  expect(get('private').hidden).toBe(true);
  setLanguage('ko',false);
  expect(sizes().value).toBe('원본');
  expect(get('close').getAttribute('aria-label')).toBe('일괄 처리 닫기');
  expect(get('hint').textContent).toContain('편집용 파일');
  setLanguage('en',false);
  expect(format.value).toBe('psd');
  expect(modal.textContent).not.toMatch(/[가-힣]/);
  (get('suggestions').children[1] as HTMLButtonElement).click();
  expect(sizes().value).toBe('1920, 960');
  (get('suggestions').children[0] as HTMLButtonElement).click();
  expect(sizes().value).toBe('Original');
  const title=modal.getAttribute('aria-label');
  controller.abort();
  setLanguage('ko',false);
  expect(modal.isConnected).toBe(false);
  expect(modal.getAttribute('aria-label')).toBe(title);
});

it('keeps typed values, personal workflow steps, filenames and unsaved output across language changes',async()=>{
  const steps=[{id:'layer.renameLayer',params:{name:'저장'}}];
  const stored=JSON.stringify({sequences:[{id:'my-user',title:'저장',steps},{id:'my-file',title:'열기',steps:[{id:'file.new',params:{}}]}]});
  localStorage.setItem(key,stored);
  const pack=vi.spyOn(archive,'archiveBytes').mockResolvedValue(new ArrayBuffer(10));
  const save=vi.spyOn(files,'writeFile').mockResolvedValue('저장.zip');
  const input=photo('저장.png');
  const {batch,report}=open([input]);
  expect(get('explain').textContent).toContain('Skipped 1 incompatible workflow.');
  const preset=get<HTMLSelectElement>('preset'),prefix=get<HTMLInputElement>('prefix'),quality=get<HTMLInputElement>('quality');
  preset.value='my-user';preset.dispatchEvent(new Event('change'));
  expect(preset.selectedOptions[0].text).toBe('My workflow · 저장');
  prefix.value='저장_';quality.value='76';sizes().value='원본, 128';
  let finish!:(value:BatchImage[])=>void;
  batch.mockReturnValueOnce(new Promise<BatchImage[]>(resolve=>{finish=resolve;}));
  setLanguage('ko',false);
  expect(preset.selectedOptions[0].text).toBe('내 순서 · 저장');
  submit();
  expect(get('list').textContent).toContain('처리 중…');
  setLanguage('en',false);
  expect(get('list').textContent).toContain('Processing…');
  expect(get('list').querySelector('button')?.getAttribute('aria-label')).toBe('Remove 저장.png from list');
  expect([preset.value,prefix.value,quality.value,sizes().value]).toEqual(['my-user','저장_','76','원본, 128']);
  expect(batch).toHaveBeenCalledOnce();
  expect(batch).toHaveBeenCalledWith(input,expect.objectContaining({steps,sizes:[0,128],quality:76,strip:true}));
  finish([256,128].map(width=>({width,height:64,bytes:new ArrayBuffer(4),warning:'Check color profile',fast:true})));
  await vi.waitFor(()=>expect(get('save').hidden).toBe(false));
  expect(get('status').textContent).toContain('1 photo → 2 files · 1 accelerated');
  expect(get('list').textContent).toContain('Review needed');
  expect(pack.mock.calls[0][0].map(row=>row.name)).toEqual(['원본/저장_저장.jpg','128px/저장_저장.jpg']);
  get('reset').click();
  expect(get('status').textContent).toContain('unsaved');
  setLanguage('ko',false);
  expect(get('status').textContent).toContain('아직 저장하지 않았습니다.');
  expect(get('save').hidden).toBe(false);
  setLanguage('en',false);
  get('save').click();
  await vi.waitFor(()=>expect(get('status').textContent).toBe('Save requested · 저장.zip'));
  expect(save.mock.calls[0][0].name).toBe('저장_.zip');
  expect(report).toHaveBeenLastCalledWith('Save requested · 저장.zip');
  expect(localStorage.getItem(key)).toBe(stored);
});

it('shows invalid input, skipped files, step errors and timeouts in the current language',async()=>{
  const {batch}=open([photo('one.png'),photo('two.png'),photo('ignore.txt')]);
  expect(get('status').textContent).toContain('Skipped 1 file.');
  sizes().value='invalid';submit();
  expect(batch).not.toHaveBeenCalled();
  expect(get('status').textContent).toContain('Use Original');
  sizes().value='Original';
  batch.mockRejectedValueOnce(new Error('1단계 (image.trim) · 출력 크기를 확인하세요.'))
    .mockRejectedValueOnce(new Error('처리 시간이 초과되었습니다.'));
  submit();
  await vi.waitFor(()=>expect(get('status').textContent).toContain('2 failed'));
  expect(get('list').textContent).toContain('Step 1 (image.trim) · Check the output size.');
  expect(get('list').textContent).toContain('Processing timed out.');
  setLanguage('ko',false);
  expect(get('status').textContent).toContain('2장 실패');
  expect(get('list').textContent).toContain('1단계 (image.trim) · 출력 크기를 확인하세요.');
  expect(sizes().value).toBe('Original');
});

it('keeps completed results after stopping and lets the user retry a canceled save',async()=>{
  const pack=vi.spyOn(archive,'archiveBytes').mockResolvedValue(new ArrayBuffer(10));
  const save=vi.spyOn(files,'writeFile').mockResolvedValueOnce(null).mockResolvedValueOnce('retry.zip');
  const {batch,stopBatch}=open([photo('first.png'),photo('second.png')]);
  let finish!:(value:BatchImage[])=>void;
  batch.mockResolvedValueOnce([{width:32,height:16,bytes:new ArrayBuffer(4),warning:''}])
    .mockReturnValueOnce(new Promise<BatchImage[]>(resolve=>{finish=resolve;}));
  submit();
  await vi.waitFor(()=>expect(batch).toHaveBeenCalledTimes(2));
  get('cancel').click();
  expect(stopBatch).toHaveBeenCalledOnce();
  expect(get('status').textContent).toContain('Finishing up');
  finish([]);
  await vi.waitFor(()=>expect(get('status').textContent).toContain('Stopped · 1 photo → 1 file'));
  expect(pack.mock.calls[0][0].map(row=>row.name)).toEqual(['first.jpg']);
  get('save').click();
  await vi.waitFor(()=>expect(get('status').textContent).toContain('Save canceled.'));
  expect(save.mock.calls[0][0].name).toBe('Batch photos.zip');
  setLanguage('ko',false);
  expect(get('status').textContent).toContain('결과를 다시 저장할 수 있습니다.');
  get('save').click();
  await vi.waitFor(()=>expect(get('status').textContent).toContain('retry.zip'));
  expect(save.mock.calls[1][0]).toBe(save.mock.calls[0][0]);
  expect(batch).toHaveBeenCalledTimes(2);
  expect(pack).toHaveBeenCalledOnce();
});

it('keeps actionable warnings and omits only the expected flattening note for flat formats',()=>{
  const warning='2 layer(s) flattened; layers, masks and blend modes are not kept';
  expect(batchWarning(warning+' · Missing profile','png')).toBe('Missing profile');
  expect(batchWarning(warning,'psd')).toBe(warning);
});

it('localizes a generated size folder and keeps the selected name intact',()=>{
  setLanguage('en',false);
  const paths=new Set<string>();
  expect(resultPath(paths,'원본.jpg','png','별_',0)).toBe('Original/별_원본.png');
  expect(resultPath(paths,'원본.jpg','png','별_',0)).toBe('Original/별_원본 (2).png');
  expect(resultPath(paths,'원본.jpg','png','별_',64)).toBe('64px/별_원본.png');
  setLanguage('ko',false);
  expect(resultPath(paths,'Original.png','png','',0)).toBe('원본/Original.png');
});
