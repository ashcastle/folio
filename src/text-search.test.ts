// @vitest-environment jsdom
import {describe, expect, it} from 'vitest';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {occurrences,renderedMatches} from './text-search';
import {installWordSearch} from './word-search';

describe('Korean search and replacement',()=>{
  const phrase='닭값';
  const words=[phrase,phrase.normalize('NFD'),'닭값'];
  it('maps every hit to the original span without splitting consonants or surrogate pairs',()=>{
    const text='😀'+words.join(',')+'행';
    for(const query of words){
      const hits=occurrences(text,query);
      expect(hits).toEqual([{from:2,to:4},{from:5,to:11},{from:12,to:16}]);
      expect(hits.map(h=>text.slice(h.from,h.to))).toEqual(words);
    }
    expect(occurrences('각 각 각 가','가')).toEqual([{from:9,to:10}]);
    expect(occurrences('İＡ.aA[1]','A[1]')).toEqual([{from:4,to:8}]);
    expect(occurrences('a.b','A.',true)).toEqual([]);
    expect(occurrences('가','ᄀ')).toEqual([]);
    expect(occurrences('ᄀ·ᄂ','ᄀ')).toEqual([{from:0,to:1}]);
  });

  it('keeps a cross-run highlight within the paragraph',()=>{
    const host=document.createElement('article');
    host.innerHTML='<p>앞 ᄃ<b>ᅡᆰ가</b>ᆹ 뒤</p><p>닭</p><p>값</p>';
    const hits=renderedMatches(host,'닭값');
    expect(hits).toHaveLength(1);
    const hit=hits[0],range=document.createRange();
    range.setStart(hit.start,hit.from);range.setEnd(hit.end,hit.to);
    expect(range.toString()).toBe('닭값');
  });

  it('edits the matched Word runs in one undo step, including literal replacements',()=>{
    const canvas=document.createElement('div'),stage=document.createElement('div');
    canvas.className='canvas';canvas.append(stage);document.body.append(canvas);
    const dialog=document.createElement('dialog');
    dialog.showModal=()=>{dialog.open=true;};
    const editor=new Editor({element:stage,extensions:[StarterKit],content:'<p>😀ᄃ<strong>ᅡᆰ</strong>값 뒤 닭값</p><p>닭값 끝</p>'});
    try{
      const original=editor.getText();
      const actions=installWordSearch(editor,dialog);
      const input=dialog.querySelector<HTMLInputElement>('#find-input')!;
      const replacement=dialog.querySelector<HTMLInputElement>('#replace-input')!;
      input.value='닭값';replacement.value='닭값 $&';
      actions.search();
      expect(dialog.querySelector('#find-status')?.textContent).toContain('총 3개');
      actions['replace-all']();
      expect(editor.getText()).toBe('😀닭값 $& 뒤 닭값 $&\n\n닭값 $& 끝');
      editor.commands.undo();
      expect(editor.getText()).toBe(original);
    }finally{editor.destroy();canvas.remove();}
  });
});

