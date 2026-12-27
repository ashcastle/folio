import { describe, expect, it } from 'vitest';
import { documentFormat, DOCUMENT_ACCEPT, isDocumentName, MAX_DOCUMENT_BYTES, validateDocumentSize, allowsEmptyDocument, suggestedCopyName } from './document-format';

describe('문서 형식과 크기', () => {
  it('사본을 다시 저장할 때 이전 사본의 이름이나 번호를 중첩하지 않는다', () => {
    const first = suggestedCopyName('월별 정산.XLSX', 'edit');
    expect(first).toBe('월별 정산 - 편집 사본.XLSX');
    const second = suggestedCopyName(first.normalize('NFD'), 'edit');
    expect(second).toBe('월별 정산 - 편집 사본 (1).XLSX');
    expect(suggestedCopyName(second, 'edit')).toBe('월별 정산 - 편집 사본 (2).XLSX');
    expect(suggestedCopyName('월별 정산 - 편집 사본 (1) - 편집 사본.xlsx', 'edit')).toBe('월별 정산 - 편집 사본 (2).xlsx');
    expect(suggestedCopyName('자료/요약 (사본).md', 'conflict')).toBe('요약 (사본) (1).md');
    expect(suggestedCopyName('자료/요약 (사본) 메모.md', 'conflict')).toBe('요약 (사본) 메모 (사본).md');
    expect(() => suggestedCopyName('이름만', 'edit')).toThrow('형식');
  });
  it('한글과 이모지가 긴 문서에서도 사본의 형식과 번호를 함께 보존한다', () => {
    for (const stem of ['정산', 'x', '📚']) {
      const copy = suggestedCopyName(stem.repeat(200) + ' - 편집 사본 (14).xlsx', 'edit');
      expect(copy.endsWith(' - 편집 사본 (15).xlsx')).toBe(true);
      expect(copy).not.toContain('\uFFFD');
      expect(Array.from(copy).length).toBeLessThanOrEqual(120);
      expect(new TextEncoder().encode(copy).length).toBeLessThanOrEqual(240);
      expect(documentFormat(copy)).toBe('xlsx');
    }
  });
  it.each(['docx', 'hwp', 'hwpx', 'xlsx', 'xls', 'csv', 'ods', 'tsv', 'pdf', 'pptx', 'ppt', 'odp', 'txt', 'md', 'html', 'htm', 'doc', 'rtf', 'odt'] as const)('%s 형식을 대소문자와 관계없이 분류한다', format => {
    expect(documentFormat(`한글 문서.${format.toUpperCase()}`)).toBe(format);
  });
  it('다른 확장자와 빈 파일, 제한 초과 파일을 거부한다', () => {
    expect(() => documentFormat('문서.pptm')).toThrow('PPTX');
    expect(() => validateDocumentSize(new Uint8Array())).toThrow('빈 파일');
    expect(() => validateDocumentSize(new Uint8Array(), true)).not.toThrow();
    expect(() => validateDocumentSize(new Uint8Array(MAX_DOCUMENT_BYTES + 1))).toThrow('32MB');
    expect(() => validateDocumentSize(new Uint8Array(MAX_DOCUMENT_BYTES))).not.toThrow();
  });
  it('빈 CSV/TSV는 빈 통합 문서로 열고 압축·바이너리 문서는 계속 거부한다',()=>{
    for(const format of ['csv','tsv'] as const)expect(()=>validateDocumentSize(new Uint8Array(),allowsEmptyDocument(format))).not.toThrow();
    for(const format of ['xlsx','xls','ods','docx','hwp','pdf'] as const)expect(()=>validateDocumentSize(new Uint8Array(),allowsEmptyDocument(format))).toThrow('빈 파일');
  });
  it('일반 프레젠테이션을 파일 선택과 드롭에 허용하고 매크로·템플릿 형식은 제외한다', () => {
    expect(DOCUMENT_ACCEPT.split(',')).toContain('.pptx');
    expect(isDocumentName('발표.PPTX')).toBe(true);
    expect(isDocumentName('발표.PPT')).toBe(true);
    expect(isDocumentName('발표.ODP')).toBe(true);
    for (const name of ['발표.pptm', '발표.potx']) {
      expect(isDocumentName(name)).toBe(false);
      expect(() => documentFormat(name)).toThrow();
    }
  });
});
