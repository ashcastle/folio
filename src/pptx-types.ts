export interface PptxState {
  dirty: boolean; revision: number; pageCount: number; currentPage: number;
  canUndo: boolean; canRedo: boolean; zoom: number; warnings: string[]; readOnly: boolean;
}
export interface PptxExport { bytes: Uint8Array; revision: number }
export type PptxShortcut = 'new-pptx' | 'open' | 'save' | 'save-as' | 'print' | 'home';
export interface PptxEditorOptions {
  chrome?:import('./embedded-chrome').EmbeddedChrome;
  locale?: 'ko' | 'en' | 'ja';
  onState?: (state: PptxState) => void;
  onError?: (message: string) => void;
  onShortcut?: (action: PptxShortcut) => void;
}
