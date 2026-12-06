// DocumentRenderRegistry: one handler per document kind, listed in kind order. Real: the registry.
import { describe, expect, it } from 'vitest';

import type { DocumentRenderKind } from './document-render.constants';
import { type DocumentRenderHandler, DocumentRenderRegistry } from './document-render.registry';

function handler(kind: DocumentRenderKind): DocumentRenderHandler {
  return { kind, sweep: () => Promise.resolve(), renderNow: () => Promise.resolve() };
}

describe('DocumentRenderRegistry', () => {
  it('returns the handler registered for a kind', () => {
    const registry = new DocumentRenderRegistry();
    const quotation = handler('quotation');
    registry.register(quotation);
    expect(registry.get('quotation')).toBe(quotation);
  });

  it('refuses a second handler for a kind and a kind with none', () => {
    const registry = new DocumentRenderRegistry();
    registry.register(handler('quotation'));
    expect(() => registry.register(handler('quotation'))).toThrow(
      'render handler already registered: quotation',
    );
    expect(() => registry.get('invoice')).toThrow('no render handler for kind: invoice');
  });
});
