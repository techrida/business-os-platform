import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../actions', () => ({
  startCountAction: vi.fn(),
  submitCountAction: vi.fn(),
  reviewCountAction: vi.fn(),
  cancelCountAction: vi.fn(),
}));

const ID = '11111111-1111-4111-8111-111111111111';
const base = {
  start: false,
  enter: false,
  submit: false,
  review: false,
  cancel: false,
  attach: false,
};

import { CountActions } from './count-actions';

function html(can: typeof base) {
  return renderToStaticMarkup(<CountActions id={ID} version={1} can={can} idempotencyKey="key" />);
}

describe('CountActions', () => {
  it('shows only the buttons the count allows', () => {
    const start = html({ ...base, start: true });
    expect(start).toContain('>Start<');
    expect(start).not.toContain('>Submit<');
    expect(start).not.toContain('>Review<');

    const review = html({ ...base, review: true });
    expect(review).toContain('>Review<');
    expect(review).not.toContain('>Start<');
  });
});
