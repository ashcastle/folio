export type PdfRotation = 0 | 90 | 180 | 270;
export interface PdfPageInfo {
  /** Zero-based page in the loaded document. Coordinates use PDF user space. */
  sourceIndex: number;
  x: number; y: number; width: number; height: number; rotation: PdfRotation;
}
export interface PdfMark {
  id: string;
  sourceIndex: number;
  kind: 'text' | 'highlight' | 'image' | 'ink';
  x: number; y: number; width: number; height: number;
  text: string;
  fontSize: number;
  color: string;
  /** Original page rotation when placing a horizontal text box or picture. */
  counterRotation?: PdfRotation;
  /** Embedded PNG/JPEG; independent of the saved stamp library. */
  imageData?: string;
  /** Points normalized within the mark, in PDF bottom-left coordinates. */
  points?: [number, number][];
  lineWidth?: number;
}
export interface PdfEdits { pages: PdfPageInfo[]; marks: PdfMark[] }
export interface PdfDocumentModel extends PdfEdits {
  /** Original bytes, retained for an untouched save. */
  source: Uint8Array;
  /** PDF without Folio annotations, for the base canvas and subsequent exports. */
  renderBytes: Uint8Array;
  /** Missing field appearances restored only on the display and print copies. */
  generatedFields?: boolean;
  warnings: string[];
  readOnly: boolean;
}
export interface PdfState {
  dirty: boolean; revision: number; pageCount: number; currentPage: number;
  canUndo: boolean; canRedo: boolean; zoom: number; warnings: string[]; readOnly: boolean;
}
/** First sheet in display points, from the same snapshot as the exported PDF. */
export interface PdfPaper { width:number; height:number; pages:number }
export interface PdfExport { bytes: Uint8Array; revision: number; paper: PdfPaper }
export interface PdfEditorOptions {
  onState?: (state: PdfState) => void;
  onError?: (message: string) => void;
  onProgress?: (message:string)=>void;
}
