// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TextStyleKit } from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import { importTextDocument } from './text-import';
import { importDocx, exportDocx } from './docx';
import { DocumentFormat } from './extensions';
import { ObjectExtensions } from './objects';

const bytes = (value: string) => new TextEncoder().encode(value);
const text = (node: JSONContent): string => node.type === 'hardBreak' ? '\n' : node.text ?? node.content?.map(text).join('') ?? '';
const find = (node: JSONContent, type: string): JSONContent[] => [...(node.type === type ? [node] : []), ...(node.content ?? []).flatMap(child => find(child, type))];
const paragraphs = (node: JSONContent) => find(node, 'paragraph').map(text);
const reopen = async (content: JSONContent) => (await importDocx(await exportDocx(content))).content;

describe('텍스트 문서 가져오기', () => {
  it('TXT의 한글·탭·빈 줄·끝 빈 줄을 편집과 DOCX 저장 왕복에서 유지한다', async () => {
    const input = '첫 줄\r\n\r\n  둘째\t줄  \r\n';
    const imported = importTextDocument(bytes(input), 'txt');
    expect(paragraphs(imported.content)).toEqual(['첫 줄', '', '  둘째\t줄  ', '']);
    expect(paragraphs(await reopen(imported.content))).toEqual(['첫 줄', '', '  둘째\t줄  ', '']);
    expect(imported.warnings).toEqual([]);
  });

  it('빈 TXT는 빈 문단으로 열린다', () => {
    expect(importTextDocument(new Uint8Array(), 'txt').content).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
  });

  it.each(['le', 'be'] as const)('BOM UTF-16%s 한글을 읽고 잘린 코드는 거부한다', order => {
    const content = '한글\n🙂';
    const raw = [order === 'le' ? 0xff : 0xfe, order === 'le' ? 0xfe : 0xff];
    for (let index = 0; index < content.length; index++) {
      const unit = content.charCodeAt(index);
      raw.push(...(order === 'le' ? [unit & 255, unit >> 8] : [unit >> 8, unit & 255]));
    }
    expect(paragraphs(importTextDocument(new Uint8Array(raw), 'txt').content)).toEqual(['한글', '🙂']);
    expect(() => importTextDocument(new Uint8Array(raw.slice(0, -1)), 'txt')).toThrow('인코딩');
  });

  it('CP949 한글을 읽고 인코딩 추정을 명시한다', () => {
    const imported = importTextDocument(new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb]), 'txt');
    expect(text(imported.content)).toBe('한글');
    expect(imported.warnings.join(' ')).toContain('CP949');
  });

  it('해석할 수 없는 바이트와 바이너리 NUL을 조용히 치환하지 않는다', () => {
    expect(() => importTextDocument(new Uint8Array([0xff]), 'txt')).toThrow('인코딩');
    expect(() => importTextDocument(bytes('a\0b'), 'txt')).toThrow('바이너리');
    expect(() => importTextDocument(bytes('a\fb'), 'txt')).toThrow('제어 문자');
    expect(() => importTextDocument(bytes('a\ufffeb'), 'txt')).toThrow('제어 문자');
    expect(importTextDocument(bytes('기존 � 문자'), 'txt').warnings.join(' ')).toContain('대체 문자');
  });
});

describe('Markdown 문서 가져오기', () => {
  it('제목·강조·링크·줄 바꿈·목록·인용·코드·표를 편집 가능한 내용으로 가져오고 DOCX에 보존한다', async () => {
    const input = '# 제목\n\n**굵게** *기울임* `code` [링크](https://example.com)  \n다음 줄\n\n3. 셋째\n4. 넷째\n\n- 항목\n  - 하위\n\n> 인용문\n> 둘째 줄\n\n```js\nconst 한글 = 1;\n\nreturn 한글;\n```\n\n| 항목 | 수량 |\n| :--- | ---: |\n| 사과 | 2 |\n| 다른 값 | 3 | 추가 칸 |';
    const imported = importTextDocument(bytes(input), 'md');
    expect(find(imported.content, 'heading')[0].attrs?.level).toBe(1);
    expect(find(imported.content, 'text').some(node => node.text === '굵게' && node.marks?.some(mark => mark.type === 'bold'))).toBe(true);
    expect(find(imported.content, 'text').find(node => node.text === '링크')?.marks?.[0].attrs?.href).toBe('https://example.com');
    expect(find(imported.content, 'orderedList')[0].attrs?.start).toBe(3);
    expect(find(imported.content, 'bulletList')).toHaveLength(2);
    expect(find(imported.content, 'paragraph').find(node => text(node).includes('인용문'))?.attrs?.indentLeft).toBe(18);
    expect(paragraphs(imported.content)).toContain('const 한글 = 1;\n\nreturn 한글;');
    expect(find(imported.content, 'tableRow').map(row => row.content?.length)).toEqual([3, 3, 3]);
    expect(find(imported.content, 'tableCell').some(cell => text(cell) === '추가 칸')).toBe(true);
    const saved = await reopen(imported.content);
    expect(text(saved)).toBe(text(imported.content));
    expect(find(saved, 'table')).toHaveLength(1);
    expect(find(saved, 'orderedList')[0].attrs?.start).toBe(3);
    expect(paragraphs(saved)).toContain('const 한글 = 1;\n\nreturn 한글;');
  });

  it('비지원 문법과 raw HTML은 실행 없이 문자로 보존하고 원격 그림은 설명으로 남긴다', async () => {
    const imported = importTextDocument(bytes('[참고][ref] <script>alert(1)</script> user_name\n\n![설계도](https://example.com/image.png)'), 'md');
    expect(text(imported.content)).toContain('[참고][ref] <script>alert(1)</script> user_name');
    expect(text(imported.content)).toContain('[그림: 설계도]');
    expect(find(imported.content, 'image')).toEqual([]);
    expect(imported.warnings.join(' ')).toContain('그림');
    expect(text(await reopen(imported.content))).toBe(text(imported.content));
  });

  it('Markdown 링크가 안전하지 않으면 원문을 남기고 실행 가능한 링크를 만들지 않는다', () => {
    const imported = importTextDocument(bytes('[클릭](javascript:alert(1))'), 'md');
    expect(text(imported.content)).toBe('[클릭](javascript:alert(1))');
    expect(find(imported.content, 'text').flatMap(node => node.marks ?? []).some(mark => mark.type === 'link')).toBe(false);
  });

  it('많은 파이프와 비정상 폭의 Markdown 표를 셀 행렬 생성 전에 거부한다', () => {
    expect(() => importTextDocument(bytes(`${'값|'.repeat(100_000)}\n|---|---|`), 'md')).toThrow('문서 구조');
    const columns = Array.from({ length: 200 }, () => '열').join('|');
    const divider = Array.from({ length: 200 }, () => '---').join('|');
    expect(() => importTextDocument(bytes([columns, divider, ...Array.from({ length: 510 }, () => columns)].join('\n')), 'md')).toThrow('문서 구조');
  });
});

describe('HTML 문서 가져오기', () => {
  it('기본 서식·표·인용·코드와 그림 설명을 보존하고 실행·네트워크 요소를 제거한다', async () => {
    const input = '<!doctype html><html><head><title>제목</title><script>window.bad=1</script><style>@import "https://example.com/a.css";</style><base href="https://example.com"></head><body><h2>본문 제목</h2><p onclick="alert(1)" style="text-align:right;background-image:url(https://example.com/x);color:#ff0000"><strong>강조</strong> <a href="https://example.com" onclick="alert(2)">안전 링크</a><a href="javascript:alert(1)">위험 링크</a></p><table><tr><th>항목</th><th>값</th></tr><tr><td>한글</td><td>42</td></tr></table><blockquote><p>인용</p></blockquote><pre><code>const x = 1;\nreturn x;</code></pre><img src="https://example.com/photo.png" alt="사진"><iframe src="https://example.com">프레임</iframe><form><label>기록</label><input value="입력값"></form></body></html>';
    const imported = importTextDocument(bytes(input), 'html');
    expect(text(imported.content)).toContain('본문 제목');
    expect(text(imported.content)).not.toContain('window.bad');
    expect(text(imported.content)).not.toContain('프레임');
    expect(text(imported.content)).toContain('[그림: 사진]');
    expect(text(imported.content)).toContain('기록입력값');
    expect(find(imported.content, 'image')).toEqual([]);
    expect(find(imported.content, 'table')).toHaveLength(1);
    expect(find(imported.content, 'paragraph').find(node => text(node).includes('강조'))?.attrs?.textAlign).toBe('right');
    expect(find(imported.content, 'paragraph').find(node => text(node) === '인용')?.attrs?.indentLeft).toBe(18);
    const links = find(imported.content, 'text').flatMap(node => node.marks ?? []).filter(mark => mark.type === 'link');
    expect(links.map(mark => mark.attrs?.href)).toEqual(['https://example.com']);
    expect(imported.warnings.length).toBeGreaterThan(0);
    const editor = new Editor({ element: document.createElement('div'), content: imported.content, extensions: [StarterKit, TableKit, TextStyleKit, TextAlign.configure({ types: ['heading', 'paragraph'] }), DocumentFormat, ...ObjectExtensions] });
    const html = editor.getHTML(); editor.destroy();
    expect(html).not.toMatch(/onclick|javascript:|<script|<iframe|background-image/);
    const saved = await reopen(imported.content);
    expect(text(saved)).toBe(text(imported.content));
    expect(paragraphs(saved)).toContain('const x = 1;\nreturn x;');
    expect(find(saved, 'tableCell').some(cell => text(cell) === '한글')).toBe(true);
  });

  it('지원 PNG data 그림만 유지하고 SVG data 그림은 설명으로 바꾼다', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+i7C8AAAAASUVORK5CYII=';
    const imported = importTextDocument(bytes(`<p>그림<img src="${png}" width="1" height="1" alt="점"><img src="data:image/svg+xml;base64,PHN2Zz4=" alt="도형"></p>`), 'htm');
    expect(find(imported.content, 'image')).toHaveLength(1);
    expect(text(imported.content)).toContain('[그림: 도형]');
    expect(find(await reopen(imported.content), 'image')).toHaveLength(1);
  });

  it('과도한 HTML 요소와 셀 병합 범위를 DOM/편집기 입력 전에 제한한다', () => {
    expect(() => importTextDocument(bytes('<p>내용</p>'.repeat(50_001)), 'html')).toThrow('문서 구조');
    expect(() => importTextDocument(bytes(`${'<div>'.repeat(140)}내용${'</div>'.repeat(140)}`), 'html')).toThrow('문서 구조');
    expect(() => importTextDocument(bytes('<table><tr><td colspan="1001">내용</td></tr></table>'), 'html')).toThrow('문서 구조');
    expect(() => importTextDocument(bytes('<table><tr><td colspan="1000" rowspan="1000">내용</td></tr></table>'), 'html')).toThrow('문서 구조');
    expect(() => importTextDocument(bytes(`<table><tr>${'<td colspan="1000">내용</td>'.repeat(101)}</tr></table>`), 'html')).toThrow('문서 구조');
  });
});
