// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast }));

const { TokenOnce } = await import('./token-once');

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  document.body.innerHTML = '';
});

const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === label) ?? null;

describe('TokenOnce', () => {
  it('shows the whole value and a Copy button named after the label', async () => {
    await mountForm(<TokenOnce label="token" value="abc123" />);
    expect(document.querySelector('[data-testid="token-once-value"]')?.textContent).toBe('abc123');
    expect(button('Copy token')).not.toBeNull();
  });

  it('copies the exact value and confirms; says so when the copy fails', async () => {
    await mountForm(<TokenOnce label="token" value="abc123" />);
    await click(button('Copy token'));
    expect(writeText).toHaveBeenCalledWith('abc123');
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith('Copied.'));

    writeText.mockRejectedValue(new Error('denied'));
    await click(button('Copy token'));
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'It could not be copied. Select it and copy it instead.',
      ),
    );
  });
});
