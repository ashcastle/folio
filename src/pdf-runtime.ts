// The modern PDF.js build requires new JS built-ins absent from older WKWebView.
// Keep the official compatibility build and its matching worker together for
// both document rendering and AI reference extraction.
type PdfRuntime = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let runtime: Promise<PdfRuntime> | undefined;

export function loadPdfRuntime(): Promise<PdfRuntime> {
  return runtime ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]).then(([pdf, worker]) => {
    pdf.GlobalWorkerOptions.workerSrc = worker.default;
    return pdf;
  }).catch(error => {
    runtime = undefined;
    throw error;
  });
}
