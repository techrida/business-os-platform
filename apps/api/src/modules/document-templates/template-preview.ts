// The PDF service behind POST /v1/document-templates/preview (unit C11): Gotenberg when GOTENBERG_URL is set, else
// null, and the preview answers 503 template_preview_unavailable. Compose passes GOTENBERG_URL to the API service;
// the production validator requires it for the worker only, so an API without it still boots.
import type { Provider } from '@nestjs/common';

import { CoreConfig } from '../../platform/config/config';
import { GotenbergClient } from '../quotations/render/gotenberg.client';

export const TEMPLATE_PREVIEW_PDF = Symbol('TEMPLATE_PREVIEW_PDF');
export const TEMPLATE_CLOCK = Symbol('TEMPLATE_CLOCK');

export interface TemplatePdf {
  htmlToPdf(html: string): Promise<Buffer>;
}

export const templatePdfProvider: Provider = {
  provide: TEMPLATE_PREVIEW_PDF,
  inject: [CoreConfig],
  useFactory: (config: CoreConfig): TemplatePdf | null =>
    config.GOTENBERG_URL === undefined
      ? null
      : new GotenbergClient(config.GOTENBERG_URL, {
          timeoutMs: config.GOTENBERG_TIMEOUT_MS,
          maxBytes: config.GOTENBERG_MAX_BYTES,
        }),
};
