// Each document type registers its handler here in its worker module's onModuleInit, the way it registers its owner
// policy, so the shared processor never imports the three sweepers.
import { Injectable } from '@nestjs/common';

import type { TxScope } from '../db/tx';
import { DOCUMENT_RENDER_KINDS, type DocumentRenderKind } from './document-render.constants';

export interface DocumentRenderHandler {
  readonly kind: DocumentRenderKind;
  /** One full sweep of this document type. */
  sweep(): Promise<unknown>;
  /** The render a commit asked for. */
  renderNow(scope: TxScope, id: string): Promise<unknown>;
}

@Injectable()
export class DocumentRenderRegistry {
  private readonly handlers = new Map<DocumentRenderKind, DocumentRenderHandler>();

  register(handler: DocumentRenderHandler): void {
    if (this.handlers.has(handler.kind)) {
      throw new Error(`render handler already registered: ${handler.kind}`);
    }
    this.handlers.set(handler.kind, handler);
  }

  get(kind: DocumentRenderKind): DocumentRenderHandler {
    const handler = this.handlers.get(kind);
    if (handler === undefined) throw new Error(`no render handler for kind: ${kind}`);
    return handler;
  }

  /** The registered handlers in DOCUMENT_RENDER_KINDS order. */
  registered(): readonly DocumentRenderHandler[] {
    return DOCUMENT_RENDER_KINDS.flatMap((kind) => {
      const handler = this.handlers.get(kind);
      return handler === undefined ? [] : [handler];
    });
  }
}
