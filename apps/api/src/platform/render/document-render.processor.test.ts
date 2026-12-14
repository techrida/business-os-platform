// DocumentRenderProcessor routes the one queue's jobs to the registered document handlers; DocumentRenderScheduler
// registers the one-minute sweep and removes the legacy schedules. Real: the processor, scheduler and registry.
// Faked: the handlers (spies) and the queues.
import type { Job, Queue } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { DOCUMENT_RENDER_KINDS, type DocumentRenderKind } from './document-render.constants';
import { DocumentRenderProcessor, DocumentRenderScheduler } from './document-render.processor';
import { type DocumentRenderHandler, DocumentRenderRegistry } from './document-render.registry';

const scope = {
  tenantId: '00000000-0000-4000-8000-0000000000a1',
  organizationId: '00000000-0000-4000-8000-0000000000b1',
};
const id = '00000000-0000-4000-8000-0000000000c1';

function job(name: string, data?: unknown): Job {
  return { name, data } as Job;
}

/** One spy handler per kind, registered; `calls` records sweeps in the order they ran. */
function setup(failing?: DocumentRenderKind) {
  const calls: DocumentRenderKind[] = [];
  const registry = new DocumentRenderRegistry();
  const handlers = Object.fromEntries(
    DOCUMENT_RENDER_KINDS.map((kind) => {
      const handler = {
        kind,
        sweep: vi.fn(() => {
          calls.push(kind);
          return kind === failing ? Promise.reject(new TypeError('boom')) : Promise.resolve();
        }),
        renderNow: vi.fn(() => Promise.resolve()),
      } satisfies DocumentRenderHandler;
      return [kind, handler];
    }),
  ) as unknown as Record<
    DocumentRenderKind,
    { sweep: ReturnType<typeof vi.fn>; renderNow: ReturnType<typeof vi.fn> }
  >;
  // Registered out of order on purpose: the processor must still run them in kind order.
  for (const kind of ['purchase_order', 'invoice', 'quotation', 'delivery_order'] as const) {
    registry.register(handlers[kind] as unknown as DocumentRenderHandler);
  }
  return { processor: new DocumentRenderProcessor(registry), handlers, calls };
}

describe('DocumentRenderProcessor', () => {
  it('runs every registered sweep for document.render.sweep', async () => {
    const { processor, handlers, calls } = setup();
    await processor.process(job('document.render.sweep'));
    for (const kind of DOCUMENT_RENDER_KINDS) expect(handlers[kind].sweep).toHaveBeenCalledOnce();
    expect(calls).toEqual(['quotation', 'invoice', 'purchase_order', 'delivery_order']);
  });

  it('goes on after one sweep throws, then fails the job naming it', async () => {
    const { processor, handlers } = setup('invoice');
    await expect(processor.process(job('document.render.sweep'))).rejects.toThrow(
      new Error('document render sweep failed for: invoice'),
    );
    expect(handlers.quotation.sweep).toHaveBeenCalledOnce();
    expect(handlers.purchase_order.sweep).toHaveBeenCalledOnce();
  });

  it.each(DOCUMENT_RENDER_KINDS)(
    "routes document.render.one to the kind's renderNow with scope and id (%s)",
    async (kind) => {
      const { processor, handlers } = setup();
      await processor.process(job('document.render.one', { kind, ...scope, id }));
      expect(handlers[kind].renderNow).toHaveBeenCalledExactlyOnceWith(scope, id);
      for (const other of DOCUMENT_RENDER_KINDS.filter((k) => k !== kind)) {
        expect(handlers[other].renderNow).not.toHaveBeenCalled();
      }
    },
  );

  it('refuses a one-render job whose data is not valid', async () => {
    const { processor, handlers } = setup();
    await expect(processor.process(job('document.render.one', { id: 'x' }))).rejects.toThrow();
    await expect(
      processor.process(job('document.render.one', { kind: 'memo', ...scope, id })),
    ).rejects.toThrow();
    for (const kind of DOCUMENT_RENDER_KINDS)
      expect(handlers[kind].renderNow).not.toHaveBeenCalled();
  });

  it('refuses a job nobody handles', async () => {
    const { processor } = setup();
    await expect(processor.process(job('other'))).rejects.toThrow(
      new Error('Unknown document render job: other'),
    );
  });

  // The old per-type queues ran one job at a time, so a document's sweep and its nudge never overlapped (two
  // overlapping failures would count two retry attempts at once). Different kinds still run side by side.
  it('runs one job of a kind at a time, and other kinds alongside', async () => {
    const { processor, handlers } = setup();
    let finishSweep!: () => void;
    const held = new Promise<void>((resolve) => (finishSweep = resolve));
    handlers.invoice.sweep.mockReturnValue(held);
    const sweep = processor.process(job('document.render.sweep'));
    await vi.waitFor(() => expect(handlers.invoice.sweep).toHaveBeenCalledOnce());
    const invoiceOne = processor.process(
      job('document.render.one', { kind: 'invoice', ...scope, id }),
    );
    await processor.process(job('document.render.one', { kind: 'quotation', ...scope, id }));
    expect(handlers.quotation.renderNow).toHaveBeenCalledOnce();
    expect(handlers.invoice.renderNow).not.toHaveBeenCalled();
    finishSweep();
    await Promise.all([sweep, invoiceOne]);
    expect(handlers.invoice.renderNow).toHaveBeenCalledExactlyOnceWith(scope, id);
    expect(handlers.purchase_order.sweep).toHaveBeenCalledOnce();
  });
});

type RemoveJobScheduler = (scheduler: string) => Promise<boolean>;

function fakeQueue(removeJobScheduler: RemoveJobScheduler = vi.fn(() => Promise.resolve(true))) {
  return { upsertJobScheduler: vi.fn(() => Promise.resolve({})), removeJobScheduler };
}

function scheduler(legacyInvoiceRemove?: RemoveJobScheduler) {
  const queues = {
    main: fakeQueue(),
    quotation: fakeQueue(),
    invoice: fakeQueue(legacyInvoiceRemove),
    purchaseOrder: fakeQueue(),
    deliveryOrder: fakeQueue(),
  };
  const instance = new DocumentRenderScheduler(
    queues.main as unknown as Queue,
    queues.quotation as unknown as Queue,
    queues.invoice as unknown as Queue,
    queues.purchaseOrder as unknown as Queue,
    queues.deliveryOrder as unknown as Queue,
  );
  return { instance, queues };
}

describe('DocumentRenderScheduler', () => {
  it('registers the one-minute sweep idempotently', async () => {
    const { instance, queues } = scheduler();
    await instance.onApplicationBootstrap();
    expect(queues.main.upsertJobScheduler).toHaveBeenCalledExactlyOnceWith(
      'document.render.sweep',
      { every: 60000 },
      expect.objectContaining({ name: 'document.render.sweep' }),
    );
  });

  it('removes the old schedules and does not fail when one removal fails', async () => {
    const { instance, queues } = scheduler(vi.fn(() => Promise.reject(new Error('valkey down'))));
    await expect(instance.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(queues.quotation.removeJobScheduler).toHaveBeenCalledExactlyOnceWith(
      'quotation.render.sweep',
    );
    expect(queues.invoice.removeJobScheduler).toHaveBeenCalledExactlyOnceWith(
      'invoice.render.sweep',
    );
    expect(queues.purchaseOrder.removeJobScheduler).toHaveBeenCalledExactlyOnceWith(
      'purchase-order.render.sweep',
    );
    expect(queues.deliveryOrder.removeJobScheduler).toHaveBeenCalledExactlyOnceWith(
      'delivery-order.render.sweep',
    );
    expect(queues.main.removeJobScheduler).not.toHaveBeenCalled();
  });
});
