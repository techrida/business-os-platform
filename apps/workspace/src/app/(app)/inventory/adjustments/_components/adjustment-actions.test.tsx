import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../actions', () => ({
  submitAdjustmentAction: vi.fn(),
  discardAdjustmentAction: vi.fn(),
}));

import { AdjustmentActions } from './adjustment-actions';

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';

function html(can: { edit: boolean; submit: boolean; discard: boolean }, hasFiles: boolean) {
  return renderToStaticMarkup(
    <AdjustmentActions id={ID} version={2} can={can} hasFiles={hasFiles} idempotencyKey={KEY} />,
  );
}

describe('the actions of a draft adjustment', () => {
  it('shows submit muted without files', () => {
    const markup = html({ edit: true, submit: false, discard: true }, false);
    expect(markup).toContain('Submit for approval');
    expect(markup).toMatch(/<button[^>]*aria-disabled="true"[^>]*>Submit for approval/);
    expect(markup).toContain('Add at least one file before you submit');
    expect(markup).toContain('Edit');
    expect(markup).toContain('Discard');
  });

  it('hides the editing controls on a non-draft', () => {
    const markup = html({ edit: false, submit: false, discard: false }, true);
    expect(markup).not.toContain('Submit for approval');
    expect(markup).not.toContain('Discard');
    expect(markup).not.toContain('>Edit<');
  });
});
