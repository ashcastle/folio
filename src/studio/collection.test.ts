import {expect,it,vi} from 'vitest';
import {language,setLanguage} from '../ui-language';
import type {StudioBridge} from './bridge';
import {installCollection} from './collection';

it.each([['ko','슬라이드 디자인 원본'],['en','Slide design project']] as const)(
  'labels the slide project in %s while preserving the selected format and filename', async (locale,title)=>{
    const initial=language();
    try{
      setLanguage(locale,false);
      const root=document.createElement('div');
      root.innerHTML='<dialog id="studio-collection"></dialog><dialog id="studio-delivery"></dialog><label id="studio-include"><input></label>';
      const dialog=root.querySelector<HTMLDialogElement>('#studio-delivery')!;
      dialog.showModal=()=>{dialog.open=true;};dialog.close=()=>{dialog.open=false;};
      const capture=vi.fn().mockResolvedValue({bytes:new ArrayBuffer(3),sources:[]}),onSave=vi.fn();
      const api={state:async()=>({active:true}),capture} as unknown as StudioBridge;
      const link={id:'deck' as const,api,signal:new AbortController().signal};
      const collection=installCollection({root,link:()=>link,file:()=>'DeckCraft demo.pptx',canWork:()=>true,
        onBusy:vi.fn(),onOpen:vi.fn(),report:vi.fn(),focus:vi.fn(),onSave});
      await collection.deliver();
      const format=dialog.querySelector<HTMLSelectElement>('#studio-format')!;
      format.value='deckcraft';format.dispatchEvent(new Event('change'));
      expect(format.selectedOptions[0].text).toBe(title);
      dialog.querySelector<HTMLButtonElement>('.studio-form-actions .studio-primary')!.click();
      await vi.waitFor(()=>expect(onSave).toHaveBeenCalledWith(expect.objectContaining({name:'DeckCraft demo.deckcraft'})));
      expect(capture).toHaveBeenCalledWith('deckcraft',false);
    }finally{setLanguage(initial,false);}
  }
);
