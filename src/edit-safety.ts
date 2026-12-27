import type { JSONContent } from '@tiptap/core';

/** Automated replacements must never discard fields, objects, or unresolved review anchors. */
export function hasProtectedContent(node:JSONContent):boolean {
  return ['image','ooxmlInline','ooxmlBlock','sectionBreak'].includes(node.type??'') || !!node.marks?.some(m=>m.type.startsWith('review')) || !!node.content?.some(hasProtectedContent);
}
export function assertAutomaticEditSafe(node:JSONContent):void {
  if(hasProtectedContent(node))throw new Error('메모·변경 내역 또는 문서 개체가 있어 자동 편집을 중단했습니다. 변경 내역을 검토하거나 개체가 없는 일반 텍스트·견적 표에서 실행하세요.');
}
