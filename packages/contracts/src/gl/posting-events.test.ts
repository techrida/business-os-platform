// P7 F34 posting-event picker contract. Run with: pnpm --filter @bos/contracts exec vitest run src/gl/posting-events.test.ts
import { describe, expect, it } from 'vitest';

import * as root from '../index.js';
import {
  POSTING_EVENT_PICK_LIMIT,
  PostingEventPickDtoSchema,
  PostingEventPickQuerySchema,
} from './posting-events.js';

describe('posting event picker contract', () => {
  it('the picker query needs an event type and trims the search', () => {
    expect(PostingEventPickQuerySchema.safeParse({}).success).toBe(false);
    expect(
      PostingEventPickQuerySchema.parse({ eventType: 'invoice_issued', q: '  INV-1 ' }),
    ).toEqual({ eventType: 'invoice_issued', q: 'INV-1' });
    expect(
      PostingEventPickQuerySchema.safeParse({ eventType: 'invoice_issued', extra: true }).success,
    ).toBe(false);
    expect(POSTING_EVENT_PICK_LIMIT).toBe(25);
    expect(root.PostingEventPickDtoSchema).toBe(PostingEventPickDtoSchema);
  });
});
