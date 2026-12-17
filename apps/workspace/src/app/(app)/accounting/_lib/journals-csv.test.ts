import { describe, expect, it } from 'vitest';

import { exportBody } from './journals-csv';

describe('accounting export form parsing', () => {
  it('accepts native POST form fields and drops empty optional inputs', async () => {
    const request = new Request('https://app.localhost/accounting/journals/export', {
      method: 'POST',
      body: new URLSearchParams({ from: '', to: '2026-12-31', number: 'JV-1' }),
    });
    await expect(exportBody(request)).resolves.toEqual({ to: '2026-12-31', number: 'JV-1' });
  });
});
