// The statement's PDF provider (P7 C26): Gotenberg when GOTENBERG_URL is set, null otherwise (the API answers 503).
// Same shape as C11's template preview provider, without the throw: this one runs in the API process, where the
// renderer is optional.
import type { Provider } from '@nestjs/common';

import { CoreConfig } from '../../../platform/config/config';
import { GotenbergClient } from '../../quotations/render/gotenberg.client';

export const STATEMENT_PDF = Symbol('STATEMENT_PDF');

export interface StatementPdf {
  htmlToPdf(html: string): Promise<Buffer>;
}

export const statementPdfProvider: Provider = {
  provide: STATEMENT_PDF,
  inject: [CoreConfig],
  useFactory: (config: CoreConfig): StatementPdf | null =>
    config.GOTENBERG_URL === undefined
      ? null
      : new GotenbergClient(config.GOTENBERG_URL, {
          timeoutMs: config.GOTENBERG_TIMEOUT_MS,
          maxBytes: config.GOTENBERG_MAX_BYTES,
        }),
};
