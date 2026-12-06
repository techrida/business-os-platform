// One limit on Chromium calls across every document type: the PDF providers of the three render worker modules all
// wrap their Gotenberg client in the same gate (RENDER_GATE from DocumentRenderModule).
export const RENDER_GATE = Symbol('RENDER_GATE');

/** The one call the gate wraps (structurally the same as each sweeper's PdfRenderer). */
export interface HtmlToPdf {
  htmlToPdf(html: string): Promise<Buffer>;
}

export class RenderGate {
  constructor(readonly limit: number) {
    throw new Error('not implemented');
  }

  /** Runs fn when fewer than `limit` calls are running; otherwise waits in arrival order. */
  run<T>(_fn: () => Promise<T>): Promise<T> {
    throw new Error('not implemented');
  }

  /** Calls running now. */
  inFlight(): number {
    throw new Error('not implemented');
  }
}

export function gatedPdfRenderer(_inner: HtmlToPdf, _gate: RenderGate): HtmlToPdf {
  throw new Error('not implemented');
}
