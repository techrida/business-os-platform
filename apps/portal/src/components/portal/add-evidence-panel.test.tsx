// C28: the panel that sends a missing document after the customer accepted.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/session', () => ({ getSession: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { AddEvidencePanel } = await import('./add-evidence-panel');

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const IDEM = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const render = () =>
  renderToStaticMarkup(
    <AddEvidencePanel
      quotationId={ID}
      idempotencyKey={IDEM}
      kinds={['purchase_order']}
      reloadHref={`/quotations/${ID}`}
    />,
  );

describe('AddEvidencePanel (C28)', () => {
  it('offers the needed kinds and Send documents with the page key', () => {
    const html = render();
    expect(html).toContain('Send the documents we need');
    expect(html).toContain('Purchase order');
    expect(html).toContain('Send documents');
    expect(html).toContain(`value="${IDEM}"`);
  });

  it('has no accept or reject controls', () => {
    const html = render();
    expect(html).not.toContain('acceptedByName');
    expect(html).not.toContain('name="comment"');
  });
});
