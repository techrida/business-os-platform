import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { FinishSetupCard } from './finish-setup-card';
import { PLATFORM_OVERVIEW_CARDS } from './platform';

describe('platform overview cards', () => {
  it('the card is registered for admins in the needs-you slot', () => {
    expect(PLATFORM_OVERVIEW_CARDS).toHaveLength(1);
    expect(PLATFORM_OVERVIEW_CARDS[0]).toEqual({
      id: 'platform.finish-setup',
      slot: 'needs-you',
      order: 10,
      permission: 'admin.settings.write',
      Card: FinishSetupCard,
    });
  });
});
