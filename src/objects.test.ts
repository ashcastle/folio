import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { ObjectExtensions, createEquation, createShape, objectDocument } from './objects';
import { exportDocx, importDocx } from './docx';
import JSZip from 'jszip';

const editors:Editor[]=[];
afterEach(()=>editors.splice(0).forEach(e=>e.destroy()));
const makeEditor=()=>{const e=new Editor({extensions:[StarterKit,...ObjectExtensions],content:'<p>본문 </p>'});editors.push(e);return e;};
describe('문서 개체',()=>{
  it('새 분수와 도형을 실제 편집기에서 삽입·취소·DOCX 저장한다',async()=>{
    const e=makeEditor();e.commands.setTextSelection(4);e.commands.insertContent([createEquation('fraction','가 & 나','2'),createShape('rect','검토 <완료>',200,100,'#dae8f0')]);
    const json=e.getJSON();expect(e.view.dom.querySelector('mfrac')).not.toBeNull();expect(e.view.dom.querySelector('svg text')?.textContent).toBe('검토 <완료>');
    const bytes=await exportDocx(json);const zip=await JSZip.loadAsync(bytes);const xml=await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('oMath');expect(xml).toContain('wps:wsp');expect(xml).toContain('가 &amp; 나');expect(xml).not.toContain('<완료>');
    expect(e.commands.undo()).toBe(true);expect(e.view.dom.querySelector('mfrac')).toBeNull();
    const restored=await importDocx(bytes);expect(JSON.stringify(restored.content)).toContain('가 &amp; 나');
  });
  it('원본 XML을 HTML로 실행하지 않는다',()=>{
    const e=makeEditor();e.commands.insertContent({type:'ooxmlInline',attrs:{xml:'<script xmlns="http://www.w3.org/1999/xhtml">alert(1)</script>',label:'보존 개체'}});
    expect(e.view.dom.querySelector('script')).toBeNull();expect(e.view.dom.textContent).toContain('보존 개체');
    expect(objectDocument('<!DOCTYPE x [<!ENTITY y SYSTEM "file:///etc/passwd">]><x>&y;</x>')).toBeNull();
  });
  it('외부 이미지 주소를 실행하지 않는다',()=>{
    const e=makeEditor();e.commands.insertContent({type:'image',attrs:{src:'https://untrusted.invalid/track',width:120,height:60}});
    expect(e.view.dom.querySelector('img')!.getAttribute('src')??'').toBe('');
  });
});
