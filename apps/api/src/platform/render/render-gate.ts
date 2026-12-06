// One limit on Chromium calls across every document type: the PDF providers of the three render worker modules all
// wrap their Gotenberg client in the same gate (RENDER_GATE from DocumentRenderModule).
export const RENDER_GATE = Symbol('RENDER_GATE');

/** The one call the gate wraps (structurally the same as each sweeper's PdfRenderer). */
export interface HtmlToPdf {
  htmlToPdf(html: string): Promise<Buffer>;
}

export class RenderGate {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 4) {
      throw new RangeError('render concurrency must be an integer from 1 to 4');
    }
  }

  /** Runs fn when fewer than `limit` calls are running; otherwise waits in arrival order. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running < this.limit) {
      this.running += 1;
    } else {
      // The finishing call hands its slot over, so the count is not raised again here.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next === undefined) this.running -= 1;
      else next();
    }
  }

  /** Calls running now. */
  inFlight(): number {
    return this.running;
  }
}

export function gatedPdfRenderer(inner: HtmlToPdf, gate: RenderGate): HtmlToPdf {
  return { htmlToPdf: (html) => gate.run(() => inner.htmlToPdf(html)) };
}
