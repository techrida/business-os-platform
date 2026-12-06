// Each document type registers its handler here in its worker module's onModuleInit, the way it registers its owner
// policy, so the shared processor never imports the three sweepers.
import { Injectable } from '@nestjs/common';

import type { TxScope } from '../db/tx';
import type { DocumentRenderKind } from './document-render.constants';

export interface DocumentRenderHandler {
  readonly kind: DocumentRenderKind;
  /** One full sweep of this document type. */
  sweep(): Promise<unknown>;
  /** The render a commit asked for. */
  renderNow(scope: TxScope, id: string): Promise<unknown>;
}

@Injectable()
export class DocumentRenderRegistry {
  register(_handler: DocumentRenderHandler): void {
    throw new Error('not implemented');
  }

  get(_kind: DocumentRenderKind): DocumentRenderHandler {
    throw new Error('not implemented');
  }

  /** The registered handlers in DOCUMENT_RENDER_KINDS order. */
  registered(): readonly DocumentRenderHandler[] {
    throw new Error('not implemented');
  }
}
