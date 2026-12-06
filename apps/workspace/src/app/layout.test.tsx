import type { ReactNode } from 'react';
import { connection } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

import RootLayout from './layout';

vi.mock('next/server', () => ({ connection: vi.fn(() => Promise.resolve()) }));
vi.mock('@/components/ui/toast', () => ({ WorkspaceToaster: () => null }));
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => children,
}));

describe('the root layout', () => {
  it('renders every page per request', async () => {
    await RootLayout({ children: null });
    expect(connection).toHaveBeenCalledTimes(1);
  });
});
