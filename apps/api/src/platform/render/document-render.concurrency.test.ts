// Round-7 U3-01: "With a fake Gotenberg that counts requests in flight, all registered document types queued
// together never exceed the configured concurrency." Real: the processor, the registry, the gate and
// gatedPdfRenderer. Faked: Gotenberg (counts calls in flight) and the registered handlers (each renders once
// through the shared gate).
import type { Job } from 'bullmq';
import { describe, expect, it } from 'vitest';

import { DOCUMENT_RENDER_KINDS } from './document-render.constants';
import { DocumentRenderProcessor } from './document-render.processor';
import { DocumentRenderRegistry } from './document-render.registry';
import { gatedPdfRenderer, type HtmlToPdf, RenderGate } from './render-gate';

const scope = {
  tenantId: '00000000-0000-4000-8000-0000000000a1',
  organizationId: '00000000-0000-4000-8000-0000000000b1',
};
const id = '00000000-0000-4000-8000-0000000000c1';

describe('the shared render gate across document types', () => {
  it.each([1, 2])(
    'all registered document types queued together never exceed the configured concurrency (%i)',
    async (limit) => {
      let inFlight = 0;
      let peak = 0;
      let calls = 0;
      const gotenberg: HtmlToPdf = {
        htmlToPdf: async () => {
          calls += 1;
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 10));
          inFlight -= 1;
          return Buffer.from('%PDF');
        },
      };
      const pdf = gatedPdfRenderer(gotenberg, new RenderGate(limit));
      const registry = new DocumentRenderRegistry();
      for (const kind of DOCUMENT_RENDER_KINDS) {
        registry.register({
          kind,
          sweep: () => Promise.resolve(),
          renderNow: () => pdf.htmlToPdf('<p>x</p>'),
        });
      }
      const processor = new DocumentRenderProcessor(registry);
      await Promise.all(
        DOCUMENT_RENDER_KINDS.map((kind) =>
          processor.process({ name: 'document.render.one', data: { kind, ...scope, id } } as Job),
        ),
      );
      expect(peak).toBe(limit);
      expect(calls).toBe(DOCUMENT_RENDER_KINDS.length);
    },
  );
});
