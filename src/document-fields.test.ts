import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TextStyleKit } from '@tiptap/extension-text-style';
import { DocumentFormat } from './extensions';
import JSZip from 'jszip';
import { createPageField, formatPageNumber, renderDocumentField, updatePageFields } from './document-fields';
import { ObjectExtensions } from './objects';
import { importDocx, exportDocx } from './docx';
import { readDocumentPartCatalog } from './document-parts';

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const simple=(code:string,result='7',attrs='')=>`<w:fldSimple xmlns:w="${W}" w:instr="${code}" ${attrs}><w:r><w:rPr><w:b/><w:color w:val="123456"/><w:sz w:val="28"/></w:rPr><w:t>${result}</w:t></w:r></w:fldSimple>`;
const complex=(code:string,result='7',attrs='')=>`<w:r><w:fldChar w:fldCharType="begin" ${attrs}/></w:r><w:r><w:instrText>${code}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>${result}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const render=(xml:string)=>{const root=document.createElement('div'),span=document.createElement('span');renderDocumentField(span,xml,'필드');root.append(span);return root;};
const context={pageNumber:8,pageCount:12,numberFormat:'lowerRoman'};
const editors:Editor[]=[];afterEach(()=>editors.splice(0).forEach(editor=>editor.destroy()));

describe('DOCX field presentation',()=>{
  it('loads the mixed section fixture stories without dropping text around fields',async()=>{
    const zip=await JSZip.loadAsync(await exportDocx({type:'doc',content:[{type:'paragraph'}]}));
    const R='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    zip.file('word/document.xml',(await zip.file('word/document.xml')!.async('string')).replace(/(<w:sectPr[^>]*>)/,'$1<w:headerReference w:type="default" r:id="rFields"/>'));
    zip.file('word/_rels/document.xml.rels',(await zip.file('word/_rels/document.xml.rels')!.async('string')).replace('</Relationships>',`<Relationship Id="rFields" Type="${R}/header" Target="header-fields.xml"/></Relationships>`));
    zip.file('word/header-fields.xml',`<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>HEADER S1 FIRST | </w:t></w:r>${simple('PAGE','99')}<w:r><w:t> / </w:t></w:r>${complex('NUMPAGES','99')}<w:r><w:t> | </w:t></w:r>${simple('PAGE','77','w:fldLock="true"')}</w:p></w:hdr>`);
    zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml')!.async('string')).replace('</Types>','<Override PartName="/word/header-fields.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'));
    const catalog=await readDocumentPartCatalog(await zip.generateAsync({type:'uint8array'}));
    const part=catalog.parts[0];
    const editor=new Editor({extensions:[StarterKit,TextStyleKit,DocumentFormat,...ObjectExtensions],content:part.content});editors.push(editor);
    expect(editor.view.dom.textContent).toBe('HEADER S1 FIRST | 99 / 99 | 77');
  });
  it('renders saved values and direct formatting for simple and complex fields',()=>{
    const simpleField=render(simple('PAGE')),complexField=render(complex('PAGE'));
    expect(simpleField.textContent).toBe('7');expect(simpleField.querySelector('span span')!.getAttribute('style')).toContain('font-size: 14pt');
    expect(complexField.textContent).toBe('7');expect(complexField.querySelector<HTMLElement>('span span')!.style.fontStyle).toBe('italic');
    updatePageFields(simpleField,context);updatePageFields(complexField,context);
    expect(simpleField.textContent).toBe('viii');expect(complexField.textContent).toBe('viii');
    expect(simpleField.querySelector<HTMLElement>('span span')!.style.color).toBe('rgb(18, 52, 86)');
  });
  it('uses total physical pages, explicit number formats and split instructions',()=>{
    const total=render(simple('NUMPAGES \\* MERGEFORMAT')),arabic=render(simple('PAGE \\* Arabic'));
    const roman=render(complex(' PA</w:instrText></w:r><w:r><w:instrText>GE \\* ROMAN '));
    for(const root of [total,arabic,roman])updatePageFields(root,context);
    expect(total.textContent).toBe('12');expect(arabic.textContent).toBe('8');expect(roman.textContent).toBe('VIII');
  });
  it.each(['superscript','subscript'])('scales %s field display without changing the stored font size',position=>{
    const xml=simple('PAGE').replace('</w:rPr>',`<w:vertAlign w:val="${position}"/></w:rPr>`),root=render(xml);
    const span=root.querySelector<HTMLElement>('span span')!;
    expect(span.style.fontSize).toBe('10.5pt');expect(span.style.verticalAlign).toBe(position==='superscript'?'super':'sub');
    updatePageFields(root,context);
    expect(root.querySelector<HTMLElement>('span span')!.style.fontSize).toBe('10.5pt');
    expect(xml).toContain('w:sz w:val="28"');
  });
  it('keeps locked, unsupported formats and nested formulas at their saved values',()=>{
    const nested=complex(' IF ','keep').replace('</w:instrText></w:r>','</w:instrText></w:r>'+complex('PAGE','99')+'<w:r><w:instrText> = 1 "yes" "no" </w:instrText></w:r>');
    for(const xml of [simple('PAGE','keep','w:fldLock="true"'),complex('PAGE','keep','w:fldLock="1"'),simple('PAGE \\# 000','keep'),simple('PAGE \\* Ordinal','keep'),simple('PAGEREF name','keep'),nested]){
      const root=render(xml);updatePageFields(root,context);expect(root.textContent).toBe('keep');expect(root.querySelector('[data-page-field]')).toBeNull();
    }
    const chapter=render(simple('PAGE','2-7'));updatePageFields(chapter,{...context,numberFormat:'chapter'});expect(chapter.textContent).toBe('2-7');
    const chapterArabic=render(simple('PAGE \\* Arabic','2-7'));updatePageFields(chapterArabic,{...context,numberFormat:'chapter'});expect(chapterArabic.textContent).toBe('2-7');
    expect(render(simple('DOCPROPERTY "EmptyValue"','').replace('"EmptyValue"','&quot;EmptyValue&quot;')).textContent).toBe('');
    const unlocked=render(simple('PAGE','keep','w:fldLock="false"'));updatePageFields(unlocked,context);expect(unlocked.textContent).toBe('viii');
  });
  it('formats supported section numbering and refuses unknown formats without inventing values',()=>{
    expect(formatPageNumber(49,'upperRoman')).toBe('XLIX');expect(formatPageNumber(27,'lowerLetter')).toBe('aa');
    expect(formatPageNumber(3,'decimalZero')).toBe('03');expect(formatPageNumber(0)).toBe('0');
    expect(formatPageNumber(0,'lowerRoman')).toBeUndefined();expect(formatPageNumber(5000,'upperRoman')).toBeUndefined();expect(formatPageNumber(3,'chineseCounting')).toBeUndefined();
  });
  it('does not execute raw field XML, even when its cached text resembles HTML',()=>{
    const root=render(simple('INCLUDETEXT &quot;https://example.invalid&quot;','&lt;script&gt;secret&lt;/script&gt;'));
    expect(root.textContent).toBe('<script>secret</script>');expect(root.querySelector('script')).toBeNull();
    expect(render('<!DOCTYPE x [<!ENTITY y SYSTEM "file:///etc/passwd">]><x>&y;</x>').textContent).toBe('필드');
  });
  it('preserves fields and cached results in the model and in DOCX after rendering',async()=>{
    const content={type:'doc',content:[{type:'paragraph',content:[createPageField('PAGE'),{type:'text',text:' / '},createPageField('NUMPAGES')]}]};
    const source=await exportDocx(content),imported=await importDocx(source);
    const editor=new Editor({extensions:[StarterKit,TextStyleKit,DocumentFormat,...ObjectExtensions],content:imported.content});editors.push(editor);
    const before=editor.getJSON(),clone=editor.view.dom.cloneNode(true) as HTMLElement;updatePageFields(clone,context);
    expect(clone.textContent).toBe('viii / 12');expect(editor.view.dom.textContent).toBe('1 / 1');expect(editor.getJSON()).toEqual(before);
    const zip=await JSZip.loadAsync(await exportDocx(editor.getJSON(),{source}));const xml=await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('w:instr="PAGE"');expect(xml).toContain('w:instr="NUMPAGES"');expect(xml).not.toContain('viii');expect(xml).not.toContain('data-page-field');
    expect(editor.can().undo()).toBe(false);
  });
});
