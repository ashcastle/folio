import {describe,it,expect,vi} from 'vitest';
import {chooseRecent,fileRow,recentName,recentFolder,recentMatches,saveLocation} from './recent-documents';
import {language,setLanguage} from './ui-language';

describe('recent file locations',()=>{
  const winHome=['C:', 'Users', 'me'].join('\\');
  const macHome='/Users';
  const temporaryRoot='/private/var/folders';
  it('shows only the final filename, preserving valid punctuation and excluding URI metadata',()=>{
    expect(recentName('/private/tmp/session/요약 #1?.docx')).toBe('요약 #1?.docx');
    expect(recentName('file:///private/tmp/session/report%20%231.docx?query')).toBe('report #1.docx');
    expect(recentName('content://provider/document/primary%3ADownload%2Fitem.pdf?x=abc')).toBe('item.pdf');
    expect(recentName('content://provider/document/secret%2F%xx')).toBe('공유 문서');
    expect(recentName('file:/private/tmp/session/notes%20%231.docx?internal-813')).toBe('notes #1.docx');
    expect(recentName('file:/private/tmp/session/%XX.docx?internal-813')).toBe('문서');
    expect(saveLocation('file:///private/tmp/session/%XX.docx?internal-813')).not.toMatch(/tmp|session|internal/);
  });
  it.each([
    ['/private/tmp/internal-813/안건.docx','임시 폴더'],
    [`${temporaryRoot}/91/secret/T/안건.docx`,'임시 폴더'],
    ['/var/folders/4w/opaque/T/안건.docx','임시 폴더'],
    ['/tmp/work/안건.docx','임시 폴더'],
    ['file:/private/tmp/internal-813/안건.docx','임시 폴더'],
    ['/Volumes/External/.TemporaryItems/internal-813/안건.docx','임시 폴더'],
    ['/private/var/mobile/Containers/Data/Application/8198/tmp/internal-813/안건.docx','임시 폴더'],
    ['C:\\Temp\\internal-813\\안건.docx','임시 폴더'],
    [`${winHome}\\AppData\\Local\\Packages\\app\\TempState\\internal-813\\안건.docx`,'임시 폴더'],
    ['file:///private/tmp/internal-813/temp%20files/안건.docx','임시 폴더'],
    ['/run/user/501/doc/internal-813/안건.docx','임시 폴더'],
    ['C:\\Windows\\Temp\\internal-813\\안건.docx','임시 폴더'],
    [`${winHome}\\AppData\\Local\\Temp\\private\\안건.docx`,'임시 폴더'],
    ['content://chat.provider/files/hidden/안건.docx','공유 문서'],
    [`${macHome}/user/Library/Application Support/App/hidden/안건.docx`,'앱 저장 공간'],
    [`${macHome}/person/안건.docx`,'홈 폴더'],
    [`${winHome}\\재무\\안건.docx`,'재무'],
    [`${macHome}/user/회의/안건.docx`.normalize('NFD'),'회의'],
  ])('does not expose internal paths for %s',(path,location)=>{
    const item={path,name:'안건.docx',time:1};
    const open=vi.fn(),forget=vi.fn();
    const row=fileRow(item,()=>open(item.path),()=>forget(item.path));
    expect(recentFolder(path)).toBe(location);
    expect(saveLocation(path)).toBe(['공유 문서','앱 저장 공간','임시 폴더'].includes(location)?location:path);
    expect(row.querySelector('bdi')?.textContent).toBe(location);
    expect(row.outerHTML).not.toContain(path);
    expect(row.outerHTML).not.toMatch(/internal-813|secret|provider|hidden|\/Users\/|\/tmp\//);
    expect(recentMatches(item,location+' 안건 DOCX')).toBe(true);
    expect(recentMatches(item,'internal-813')).toBe(false);
    const legacy={...item,name:path};
    const legacyRow=fileRow(legacy,open,forget);
    expect(legacyRow.querySelector('strong')?.textContent).toBe('안건.docx');
    expect(legacyRow.outerHTML).not.toMatch(/internal-813|secret|provider|hidden|file:|[\\/](Users|tmp)[\\/]/);
    expect(recentMatches(legacy,'internal-813')).toBe(false);
    row.querySelector('button')!.click();
    row.querySelectorAll('button')[1].click();
    expect(open).toHaveBeenCalledWith(path);
    expect(forget).toHaveBeenCalledWith(path);
  });

  it('keeps the original handle and the localized recent dialog accessible with an out-of-range timestamp',async({onTestFinished})=>{
    const original=language();
    onTestFinished(()=>setLanguage(original,false));
    setLanguage('en',false);
    const prototype=HTMLDialogElement.prototype;
    for(const method of ['showModal','close'] as const){
      if(typeof prototype[method]==='function')continue;
      Object.defineProperty(prototype,method,{configurable:true,value:function(this:HTMLDialogElement){
        this.open=method==='showModal';
        if(!this.open)this.dispatchEvent(new Event('close'));
      }});
      onTestFinished(()=>{Reflect.deleteProperty(prototype,method);});
    }
    const path='file:/private/tmp/internal-813/회의%20자료.docx?secret';
    const item={path,name:path,time:Number.MAX_SAFE_INTEGER};
    const picked=chooseRecent([item]);
    const dialog=document.querySelector<HTMLDialogElement>('.recent-dialog')!;
    expect(dialog?.getAttribute('aria-label')).toBe('Open recent');
    expect(dialog.outerHTML).not.toMatch(/internal-813|secret|\/tmp\//);
    expect(dialog.querySelector('strong')?.textContent).toBe('회의 자료.docx');
    expect(dialog.querySelector('bdi')?.textContent).toBe('Temporary folder');
    expect(dialog.querySelector('.startup-time')?.textContent).toBe('');
    dialog.querySelector<HTMLButtonElement>('.startup-file-row button')!.click();
    await expect(picked).resolves.toBe(item);
  });
});
